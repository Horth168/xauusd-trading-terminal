import { describe, expect, it } from 'vitest';
import {
  applyBrokerTz, brokerCosts, brokerTimeToUnix, dedupeExtracted, draftNet, draftProblems, draftToTrade, draftTotals, findExistingDuplicate,
  makeDrafts, parseWallTime, pnlCheck, type ExtractedTrade,
} from './screenshotParse';
import { netOf, type JournalTrade } from './stats';

const sec = (iso: string) => Date.parse(iso) / 1000;
const row = (extra: Partial<ExtractedTrade> = {}): ExtractedTrade => ({
  ticket: '123456789', symbol: 'XAUUSD', side: 'sell', lots: 0.1, openPrice: 2650.12, closePrice: 2645.8, sl: null, tp: null,
  openTime: '2024.11.28 14:03:22', openTimeText: '2024.11.28 14:03:22', closeTime: '2024.11.28 15:10:05', closeTimeText: '2024.11.28 15:10:05',
  profit: 43.2, commission: -0.7, swap: 0, kind: 'closed_position', uncertain: [], rowText: 'XAUUSD, sell 0.10', imageIndexes: [0], ...extra,
});
const existingTrade = (extra: Partial<JournalTrade> = {}): JournalTrade => ({
  id: 'ex1', date: sec('2024-11-28T15:10:05Z'), openTime: sec('2024-11-28T14:03:22Z'), instrument: 'XAUUSD', side: 'sell', entry: 2650.12, exit: 2645.8, lots: 0.1, pnl: 43.2, fees: 0.7, ...extra,
});

describe('broker time → unix', () => {
  it('parses MT5 and ISO-like wall times', () => {
    expect(parseWallTime('2024.11.28 14:03:22')).toEqual({ y: 2024, mo: 11, d: 28, h: 14, mi: 3, s: 22 });
    expect(parseWallTime('2024-11-28 14:03')).toEqual({ y: 2024, mo: 11, d: 28, h: 14, mi: 3, s: 0 });
    expect(parseWallTime('2024/1/5T09:00:00')).toEqual({ y: 2024, mo: 1, d: 5, h: 9, mi: 0, s: 0 });
    expect(parseWallTime('14:03')).toBeNull();
    expect(parseWallTime('2024.02.30 10:00')).toBeNull();
    expect(parseWallTime('2024.11.28 25:00')).toBeNull();
    expect(parseWallTime(null)).toBeNull();
  });

  it('Exness server time (UTC+0) maps straight to UTC', () => {
    expect(brokerTimeToUnix('2024.11.28 14:03:22', 'UTC')).toBe(sec('2024-11-28T14:03:22Z'));
  });

  it('fixed and DST-aware broker zones', () => {
    expect(brokerTimeToUnix('2024.11.28 14:00:00', 'Etc/GMT-2')).toBe(sec('2024-11-28T12:00:00Z')); // UTC+2
    expect(brokerTimeToUnix('2024.11.28 14:00:00', 'Europe/Athens')).toBe(sec('2024-11-28T12:00:00Z')); // winter UTC+2
    expect(brokerTimeToUnix('2024.07.01 14:00:00', 'Europe/Athens')).toBe(sec('2024-07-01T11:00:00Z')); // summer UTC+3
    expect(brokerTimeToUnix('2024.11.28 07:00', 'Asia/Phnom_Penh')).toBe(sec('2024-11-28T00:00:00Z'));
    expect(brokerTimeToUnix('garbage', 'UTC')).toBeNull();
  });
});

describe('duplicates across overlapping screenshots', () => {
  it('merges the same ticket, fills missing fields, unions images', () => {
    const r = dedupeExtracted([row({ sl: null, imageIndexes: [0] }), row({ sl: 2660, commission: null, imageIndexes: [1], rowText: 'detail' }), row({ ticket: '999', imageIndexes: [1] })]);
    expect(r.trades).toHaveLength(2);
    expect(r.merged).toBe(1);
    expect(r.trades[0].sl).toBe(2660);
    expect(r.trades[0].commission).toBe(-0.7);
    expect(r.trades[0].imageIndexes).toEqual([0, 1]);
    expect(r.warnings).toHaveLength(0);
  });

  it('without tickets matches identical open time + price + lots; conflicts are flagged uncertain', () => {
    const r = dedupeExtracted([row({ ticket: null }), row({ ticket: null, profit: 43.5 }), row({ ticket: null, openTime: '2024.11.28 14:05:00' })]);
    expect(r.trades).toHaveLength(2);
    expect(r.trades[0].uncertain).toContain('profit');
    expect(r.warnings).toHaveLength(1);
  });

  it('does not merge different sides or lots', () => {
    expect(dedupeExtracted([row({ ticket: null }), row({ ticket: null, side: 'buy' })]).trades).toHaveLength(2);
    expect(dedupeExtracted([row({ ticket: null }), row({ ticket: null, lots: 0.2 })]).trades).toHaveLength(2);
  });
});

describe('duplicates against the journal', () => {
  const c = { openTime: sec('2024-11-28T14:03:22Z'), closeTime: sec('2024-11-28T15:10:05Z'), entry: 2650.12, lots: 0.1, side: 'sell' as const, ticket: null };
  it('same open/close time within ±60 s and same entry/lots', () => {
    expect(findExistingDuplicate(c, [existingTrade()])).toBe('ex1');
    expect(findExistingDuplicate({ ...c, closeTime: c.closeTime + 59, openTime: c.openTime - 45 }, [existingTrade()])).toBe('ex1');
    expect(findExistingDuplicate({ ...c, closeTime: c.closeTime + 61 }, [existingTrade()])).toBeNull();
    expect(findExistingDuplicate({ ...c, lots: 0.2 }, [existingTrade()])).toBeNull();
    expect(findExistingDuplicate({ ...c, entry: 2650.5 }, [existingTrade()])).toBeNull();
    expect(findExistingDuplicate({ ...c, side: 'buy' }, [existingTrade()])).toBeNull();
  });
  it('records without openTime match on close time; MT5 position id always matches', () => {
    expect(findExistingDuplicate(c, [existingTrade({ openTime: undefined })])).toBe('ex1');
    expect(findExistingDuplicate({ ...c, closeTime: null, ticket: '42' }, [existingTrade({ mt5PositionId: 42, date: 1 })])).toBe('ex1');
  });
});

describe('P&L check and cost signs', () => {
  it('flags a broker profit that differs from prices by more than $0.05', () => {
    expect(pnlCheck({ side: 'sell', entry: 2650.12, exit: 2645.8, lots: 0.1, profit: 43.2 }, 100)).toEqual({ calculated: 43.2, mismatch: false, diff: 0 });
    expect(pnlCheck({ side: 'sell', entry: 2650.12, exit: 2645.8, lots: 0.1, profit: 43.25 }, 100).mismatch).toBe(false);
    const m = pnlCheck({ side: 'sell', entry: 2650.12, exit: 2645.8, lots: 0.1, profit: 43.3 }, 100);
    expect(m.mismatch).toBe(true);
    expect(m.diff).toBe(0.1);
    expect(pnlCheck({ side: 'buy', entry: 2650, exit: null, lots: 0.1, profit: 5 }, 100)).toEqual({ calculated: null, mismatch: false, diff: null });
  });

  it('commission is a cost, swap is signed (negative = charge)', () => {
    expect(brokerCosts(-0.7, -1.25)).toEqual({ commission: 0.7, swap: 1.25 });
    expect(brokerCosts(0.7, 2.4)).toEqual({ commission: 0.7, swap: -2.4 }); // swap credit
    expect(brokerCosts(null, 0)).toEqual({ commission: undefined, swap: 0 });
  });
});

describe('extracted row → JournalTrade', () => {
  const opts = { brokerTz: 'UTC', contractSize: 100, existing: [] as JournalTrade[] };

  it('matching profit → calculated gross, costs mapped, times in unix, selected by default', () => {
    const [d] = makeDrafts([row({ swap: -1.1 })], opts);
    expect(d.useBrokerProfit).toBe(false);
    expect(d.selected).toBe(true);
    const t = draftToTrade(d, 100, ['https://x/shot.jpg']);
    expect(t).toMatchObject({
      date: sec('2024-11-28T15:10:05Z'), openTime: sec('2024-11-28T14:03:22Z'), instrument: 'XAUUSD', side: 'sell', entry: 2650.12, exit: 2645.8, lots: 0.1,
      sl: null, tp: null, contractSize: 100, commission: 0.7, swap: 1.1, fees: 1.8, pnl: 43.2, pnlOverride: false, mt5PositionId: 123456789,
      screenshotsAfter: ['https://x/shot.jpg'], source: 'screenshot',
    });
    expect(netOf(t as JournalTrade)).toBeCloseTo(41.4, 6);
  });

  it('mismatched profit → broker figure kept as pnlOverride', () => {
    const [d] = makeDrafts([row({ profit: 44 })], opts);
    expect(d.useBrokerProfit).toBe(true);
    const t = draftToTrade(d, 100);
    expect(t.pnl).toBe(44);
    expect(t.pnlOverride).toBe(true);
    expect(t.screenshotsAfter).toBeUndefined();
  });

  it('incomplete or open rows are not selected and cannot be saved', () => {
    const [open, noExit] = makeDrafts([row({ kind: 'open_position', closePrice: null, closeTime: null }), row({ ticket: '2', closePrice: null })], opts);
    expect(open.selected).toBe(false);
    expect(draftProblems(open, 100)).toContain('still open — no close');
    expect(noExit.selected).toBe(false);
    expect(() => draftToTrade(noExit, 100)).toThrow(/close price missing/);
  });

  it('existing journal duplicates are unchecked by default', () => {
    const [d] = makeDrafts([row()], { ...opts, existing: [existingTrade({ mt5PositionId: undefined })] });
    expect(d.duplicateOf).toBe('ex1');
    expect(d.selected).toBe(false);
  });

  it('changing the broker zone recomputes unedited times only', () => {
    const drafts = makeDrafts([row(), row({ ticket: '7' })], opts);
    drafts[1] = { ...drafts[1], timesEdited: true };
    const next = applyBrokerTz(drafts, 'Etc/GMT-2', []);
    expect(next[0].closeTime).toBe(sec('2024-11-28T13:10:05Z'));
    expect(next[1].closeTime).toBe(sec('2024-11-28T15:10:05Z'));
  });

  it('totals over selected drafts', () => {
    const drafts = makeDrafts([row(), row({ ticket: '2', side: 'buy', profit: -43.2, commission: 0, swap: 0 }), row({ ticket: '3', closePrice: null })], opts);
    expect(draftNet(drafts[0], 100)).toBe(42.5);
    expect(draftTotals(drafts, 100)).toEqual({ count: 2, net: -0.7, wins: 1, losses: 1 });
  });
});
