import { describe, expect, it } from 'vitest';
import { composeTradeTimes, grossFromNet, grossPnl, inferOverride, plannedRR, realizedR, resolvePnl, tradeCosts } from './calc';
import {
  bestWorst, bySession, byStrategy, byWeekday, compactSigned, heatAlpha, maxDrawdown, monthGrid, monthSummary, performance,
  pnlHistogram, profitFactor, sessionOf, avgHoldingSeconds, rStats, shiftMonth, sessionLabelInTz,
} from './analytics';
import { accountOverview, cashSummary, equitySeries, monthlyCashflows, splitCashflows, summarize, type AccountBalance, type CashFlow, type JournalTrade } from './stats';
import { exportCsv, parseTradeCsv } from './csv';
import { fromLocalInput } from '../lib/time';

const PP = 'Asia/Phnom_Penh';
const sec = (iso: string) => Date.parse(iso) / 1000;
let n = 0;
const T = (closeIso: string, pnl: number, extra: Partial<JournalTrade> = {}): JournalTrade => ({
  id: `t${n++}`, date: sec(closeIso), instrument: 'XAUUSD', side: 'buy', entry: 2000, exit: 2001, lots: 0.1, pnl, fees: 0, ...extra,
});
const C = (type: 'deposit' | 'withdrawal', iso: string, amountUsd: number): CashFlow => ({ id: `c${n++}`, type, date: sec(iso), amount: amountUsd, currency: 'USD', amountUsd });

describe('trade P&L', () => {
  it('gross = (exit − entry) × lots × contract size, signed by side', () => {
    expect(grossPnl({ side: 'buy', entry: 2000, exit: 2012.5, lots: 0.2, contractSize: 100 })).toBe(250);
    expect(grossPnl({ side: 'sell', entry: 2000, exit: 2012.5, lots: 0.2, contractSize: 100 })).toBe(-250);
    expect(grossPnl({ side: 'sell', entry: 2350.4, exit: 2341.15, lots: 1, contractSize: 100 })).toBe(925);
    expect(grossPnl({ side: 'buy', entry: 2000, exit: 2010, lots: 0.5, contractSize: 1 })).toBe(5); // custom contract size
    expect(grossPnl({ side: 'buy', entry: 2000, exit: undefined, lots: 1, contractSize: 100 })).toBeNull();
    expect(grossPnl({ side: 'buy', entry: 2000, exit: 2001, lots: 0, contractSize: 100 })).toBeNull();
  });

  it('net = gross − commission − swap − other fees (costs positive, credits negative)', () => {
    const r = resolvePnl({ side: 'buy', entry: 2000, exit: 2010, lots: 0.1, contractSize: 100, commission: 0.7, swap: 1.3, otherFees: 0.5 });
    expect(r).toMatchObject({ pnl: 100, fees: 2.5, net: 97.5, manual: false });
    expect(resolvePnl({ side: 'buy', entry: 2000, exit: 2010, lots: 0.1, contractSize: 100, swap: -2 }).net).toBe(102); // swap credit
    // legacy record: combined fees only
    expect(tradeCosts({ fees: 3 })).toBe(3);
    expect(tradeCosts({ fees: 3, commission: 1 })).toBe(1); // breakdown wins over legacy total
  });

  it('manual override keeps the broker result instead of the price calculation', () => {
    const r = resolvePnl({ side: 'buy', entry: 2000, exit: 2010, lots: 0.1, contractSize: 100, pnl: 98.4, pnlOverride: true, commission: 0.4 });
    expect(r).toMatchObject({ pnl: 98.4, calculated: 100, net: 98, manual: true });
    expect(grossFromNet(98, { commission: 0.4 })).toBe(98.4);
    // missing prices → whatever the user typed
    expect(resolvePnl({ side: 'buy', pnl: 12, fees: 1 })).toMatchObject({ pnl: 12, net: 11, manual: true });
  });

  it('legacy records without the flag are edited as overrides unless they match the calculation', () => {
    expect(inferOverride({ side: 'buy', entry: 2000, exit: 2010, lots: 0.1, contractSize: 100, pnl: 100 })).toBe(false);
    expect(inferOverride({ side: 'buy', entry: 2000, exit: 2010, lots: 0.1, contractSize: 100, pnl: 87 })).toBe(true);
    expect(inferOverride({ side: 'buy', entry: 2000, exit: 2010, lots: 0.1, pnl: 87, pnlOverride: false })).toBe(false);
  });

  it('R multiples only with a stop loss', () => {
    expect(realizedR({ side: 'buy', entry: 2000, exit: 2020, sl: 1990 })).toBe(2);
    expect(realizedR({ side: 'sell', entry: 2000, exit: 2005, sl: 2010 })).toBe(-0.5);
    expect(realizedR({ side: 'buy', entry: 2000, exit: 2020, sl: null })).toBeNull();
    expect(plannedRR({ entry: 2000, sl: 1990, tp: 2030 })).toBe(3);
    const s = rStats([T('2024-03-01T05:00:00Z', 1, { exit: 2020, sl: 1990 }), T('2024-03-01T06:00:00Z', 1, { exit: 1990, sl: 1990 }), T('2024-03-01T07:00:00Z', 1)]);
    expect(s).toMatchObject({ avgR: 0.5, nR: 2 });
  });

  it('composes entry/exit times in the user timezone, rolling exit to the next day', () => {
    const fl = (v: string) => fromLocalInput(v, PP);
    const a = composeTradeTimes('2024-03-05', '23:30', '01:15', fl);
    expect(new Date(a.openTime! * 1000).toISOString()).toBe('2024-03-05T16:30:00.000Z');
    expect(new Date(a.date * 1000).toISOString()).toBe('2024-03-05T18:15:00.000Z');
    expect(composeTradeTimes('2024-03-05', undefined, undefined, fl)).toEqual({ openTime: undefined, date: sec('2024-03-05T05:00:00Z') });
  });
});

describe('summaries', () => {
  it('drawdown from cumulative realized P&L and profit factor', () => {
    expect(maxDrawdown([100, -30, -50, 40, -90, 200])).toEqual({ amount: 130, peak: 100, trough: -30 });
    expect(maxDrawdown([-20, -10]).amount).toBe(30);
    expect(profitFactor([100, -50, 50, -25])).toBe(2);
    expect(profitFactor([10])).toBe(Infinity);
    expect(profitFactor([])).toBe(0);
  });

  it('calendar days use the Asia/Phnom_Penh day boundary (UTC+7)', () => {
    const trades = [
      T('2024-03-04T16:59:00Z', 50), // 23:59 on Mar 4 local
      T('2024-03-04T17:00:00Z', -20), // 00:00 on Mar 5 local
      T('2024-03-05T10:00:00Z', -10, { fees: 1 }),
      T('2024-03-31T18:00:00Z', 40), // 01:00 on Apr 1 local → not March
      T('2024-03-06T03:00:00Z', 0),
    ];
    const m = monthSummary(trades, '2024-03', PP);
    expect(m.days.get('2024-03-04')).toMatchObject({ pnl: 50, count: 1 });
    expect(m.days.get('2024-03-05')).toMatchObject({ pnl: -31, count: 2 });
    expect(m.days.has('2024-03-31')).toBe(false);
    expect(m).toMatchObject({ netProfit: 50, netLoss: -31, totalNet: 19, winningDays: 1, losingDays: 1, breakevenDays: 1, tradingDays: 3, totalTrades: 4, wins: 1, losses: 2, winRate: 25, maxAbs: 50 });
    expect(m.bestDay?.day).toBe('2024-03-04');
    expect(m.worstDay?.day).toBe('2024-03-05');
    expect(m.avgDaily).toBeCloseTo(19 / 3);
    // in UTC the first two trades fall on the same day
    expect(monthSummary(trades, '2024-03', 'UTC').days.get('2024-03-04')).toMatchObject({ pnl: 30, count: 2 });
  });

  it('builds the Monday-first month grid and month navigation', () => {
    const g = monthGrid('2024-09'); // Sep 1 2024 is a Sunday
    expect(g[0].slice(0, 6).every((c) => c === null)).toBe(true);
    expect(g[0][6]).toBe('2024-09-01');
    expect(g.flat().filter(Boolean)).toHaveLength(30);
    expect(shiftMonth('2024-01', -1)).toBe('2023-12');
    expect(shiftMonth('2024-12', 1)).toBe('2025-01');
    expect(heatAlpha(0, 100)).toBe(0);
    expect(heatAlpha(100, 100)).toBeCloseTo(0.7);
    expect(heatAlpha(-50, 100)).toBeCloseTo(0.41);
    expect(compactSigned(1234)).toBe('+1.2k');
    expect(compactSigned(-85.4)).toBe('−85');
  });

  it('groups by weekday (close date, local tz) and by session (entry time, UTC hours)', () => {
    const trades = [
      T('2024-03-03T18:00:00Z', 10), // Sun 18:00 UTC = Mon 01:00 Phnom Penh
      T('2024-03-05T14:00:00Z', -5, { openTime: sec('2024-03-05T08:00:00Z') }), // Tue, London entry
      T('2024-03-05T16:00:00Z', 20, { openTime: sec('2024-03-05T13:00:00Z'), strategy: 'NY reversal' }), // NY entry
      T('2024-03-06T02:00:00Z', -8, { strategy: 'Asia range' }), // no openTime → close time 02:00 UTC = Asia
    ];
    const wd = byWeekday(trades, PP);
    expect(wd.map((g) => g.key)).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(wd[0]).toMatchObject({ pnl: 10, count: 1 });
    expect(wd[1]).toMatchObject({ pnl: 15, count: 2, wins: 1, losses: 1 });
    expect(wd[2]).toMatchObject({ pnl: -8 });
    expect(byWeekday(trades, 'UTC')[6]).toMatchObject({ pnl: 10 }); // Sunday in UTC
    expect(bestWorst(wd)).toMatchObject({ best: { key: 'Tue' }, worst: { key: 'Wed' } });
    expect(sessionOf(sec('2024-03-05T06:59:00Z'))).toBe('Asia');
    expect(sessionOf(sec('2024-03-05T07:00:00Z'))).toBe('London');
    expect(sessionOf(sec('2024-03-05T12:00:00Z'))).toBe('New York');
    expect(sessionOf(sec('2024-03-05T21:00:00Z'))).toBe('Asia');
    expect(bySession(trades).map((g) => [g.key, g.pnl])).toEqual([['Asia', -8], ['London', -5], ['New York', 30]]);
    expect(sessionLabelInTz({ fromUtc: 7, toUtc: 12 }, PP)).toBe('14:00–19:00');
    expect(byStrategy(trades).map((g) => g.key)).toEqual(['NY reversal', '(no strategy)', 'Asia range']);
    expect(avgHoldingSeconds(trades)).toEqual({ avg: 3 * 3600 * 1.5, n: 2 });
  });

  it('histogram buckets never mix wins and losses', () => {
    const h = pnlHistogram([-95, -20, -5, 0, 5, 40, 120]);
    expect(h.reduce((a, b) => a + b.count, 0)).toBe(7);
    for (const b of h) expect(b.from >= 0 || b.to <= 0).toBe(true);
    expect(pnlHistogram([])).toEqual([]);
  });

  it('performance KPIs for a period, equity growth from recorded deposits', () => {
    const trades = [T('2024-02-10T05:00:00Z', 100), T('2024-03-02T05:00:00Z', 60, { strategy: 'A' }), T('2024-03-03T05:00:00Z', -30, { strategy: 'B' })];
    const flows = [C('deposit', '2024-01-01T00:00:00Z', 1000), C('deposit', '2024-03-10T00:00:00Z', 5000)];
    const p = performance(trades, flows, 'UTC', sec('2024-03-01T00:00:00Z'), sec('2024-04-01T00:00:00Z'));
    expect(p.summary.netPnl).toBe(30);
    expect(p.startEquity).toBe(1100);
    expect(p.equityGrowthPct).toBeCloseTo((30 / 1100) * 100);
    expect(p.profitFactor).toBe(2);
    expect(p.drawdown.amount).toBe(30);
    expect(p.bestStrategy?.key).toBe('A');
    expect(p.worstStrategy?.key).toBe('B');
    expect(p.curve.map((c) => c.cum)).toEqual([60, 30]);
    expect(performance(trades, [], 'UTC', 0, Infinity).equityGrowthPct).toBeNull();
  });
});

describe('cash flows', () => {
  const balance: AccountBalance = { id: 'balance', type: 'balance', amount: 1300, asOf: sec('2024-03-20T00:00:00Z') };
  const items = [C('deposit', '2024-01-05T00:00:00Z', 1000), C('withdrawal', '2024-03-01T00:00:00Z', 200), C('deposit', '2024-03-02T00:00:00Z', 300), balance as unknown as CashFlow];

  it('balance doc is never counted as a deposit or withdrawal', () => {
    expect(cashSummary(items)).toEqual({ totalDeposited: 1300, totalWithdrawn: 200, netContribution: 1100 });
    expect(equitySeries([], items).at(-1)).toMatchObject({ contribution: 1100 });
    const s = splitCashflows(items);
    expect(s.flows).toHaveLength(3);
    expect(s.balance?.amount).toBe(1300);
  });

  it('monthly deposit/withdrawal summary in local months', () => {
    const m = monthlyCashflows([...items, C('deposit', '2024-02-29T18:00:00Z', 50)], PP); // Mar 1 01:00 local
    expect(m.map((x) => x.month)).toEqual(['2024-03', '2024-01']);
    expect(m[0]).toMatchObject({ deposits: 350, withdrawals: 200, net: 150, count: 3 });
  });

  it('keeps trading P&L, net cash contribution and balance separate', () => {
    const trades = [T('2024-03-05T05:00:00Z', 250, { fees: 10 })];
    const o = accountOverview(trades, items, 'UTC');
    expect(o).toEqual({ netTradingPnl: 240, netContribution: 1100, estimatedEquity: 1340, reportedBalance: 1300, unexplained: -40 });
    expect(summarize(trades, 'UTC').netPnl).toBe(240); // deposits never enter trading P&L
  });
});

describe('CSV', () => {
  it('round-trips every field through export and import', () => {
    const t = T('2024-03-05T10:00:00Z', 98.4, {
      openTime: sec('2024-03-05T08:00:00Z'), exit: 2010, sl: 1995, tp: 2020, contractSize: 100, commission: 0.4, swap: -1, otherFees: 0.2, fees: -0.4,
      pnlOverride: true, strategy: 'London breakout', timeframe: 'M15', emotion: 'calm', mistakes: 'moved SL', lessons: 'wait for close', notes: 'a, "quoted" note',
      screenshotsBefore: ['https://x/a.jpg'], screenshotsAfter: ['data:image/jpeg;base64,xx'], source: 'manual',
    });
    const { trades, skipped } = parseTradeCsv(exportCsv([t]));
    expect(skipped).toBe(0);
    expect(trades[0]).toMatchObject({
      date: t.date, openTime: t.openTime, side: 'buy', entry: 2000, exit: 2010, sl: 1995, tp: 2020, lots: 0.1, contractSize: 100,
      pnl: 98.4, commission: 0.4, swap: -1, otherFees: 0.2, fees: -0.4, pnlOverride: true, strategy: 'London breakout', timeframe: 'M15',
      emotion: 'calm', mistakes: 'moved SL', lessons: 'wait for close', notes: 'a, "quoted" note', screenshotsBefore: ['https://x/a.jpg'],
    });
    expect(trades[0].screenshotsAfter).toBeUndefined(); // inline images are not exported
  });

  it('imports generic broker CSV (signed swap, commission as cost)', () => {
    const csv = 'Close Time,Symbol,Type,Volume,Open Price,Close Price,Commission,Swap,Profit\n2024-03-05 10:00:00,XAUUSD,sell,0.5,2010,2000,-3.5,-1.2,500';
    const { trades } = parseTradeCsv(csv);
    expect(trades[0]).toMatchObject({ side: 'sell', pnl: 500, commission: 3.5, swap: 1.2, fees: 4.7, pnlOverride: true, date: sec('2024-03-05T10:00:00Z') });
    // without a profit column, gross is calculated from prices × contract size
    const { trades: t2 } = parseTradeCsv('date,side,entry,exit,lots\n2024-03-05T10:00:00Z,buy,2000,2003,0.1', 100);
    expect(t2[0]).toMatchObject({ pnl: 30, pnlOverride: false, fees: 0 });
  });
});
