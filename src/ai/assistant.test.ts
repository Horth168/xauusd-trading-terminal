import { describe, expect, it } from 'vitest';
import { analyze } from './analyze';
import { answerAssistant, ASSISTANT_QUESTIONS } from './answers';
import { mergeConfig } from './config';
import { candleSet, snapshotAt, syntheticM1 } from './testdata';
import { buildContextPack, buildJournalPack } from './ui/assistantContext';
import { parseMarkdown } from './ui/Markdown';
import type { JournalTrade } from '../journal/stats';

const T = Date.UTC(2026, 10, 2, 9) / 1000;
const trade = (i: number, pnl: number, extra: Partial<JournalTrade> = {}): JournalTrade => ({
  id: `t${i}`, date: T + i * 3600, openTime: T + i * 3600 - 600, instrument: 'XAUUSD', side: i % 2 ? 'sell' : 'buy', entry: 4000, exit: 4000 + pnl / 100, lots: 0.1, pnl, fees: 1, ...extra,
});

describe('assistant grounding', () => {
  const set = candleSet(syntheticM1(60 * 24 * 6, 11));
  const asOf = set.M5![1300].time;
  const report = analyze(set, snapshotAt(set, asOf), mergeConfig({}), { asOf });
  const trades = [trade(0, 50), trade(1, -80, { sl: null }), trade(2, -60, { emotion: 'revenge' }), trade(3, -70), trade(4, 40)];
  const journal = buildJournalPack(trades, [{ id: 'balance', type: 'balance', amount: 1000, asOf: T } as any, { id: 'd', type: 'deposit', date: T, amount: 500, currency: 'USD', amountUsd: 500 } as any], 'UTC', T + 10 * 3600);

  it('has the 15 suggested questions', () => {
    expect(ASSISTANT_QUESTIONS).toHaveLength(15);
  });

  it('builds the journal pack from real trades and ignores the balance doc as cash flow', () => {
    expect(journal!.trades).toBe(5);
    expect(journal!.account.deposits).toBe(500);
    expect(journal!.account.reportedBalance).toBe(1000);
    expect(journal!.observations.join(' ')).toMatch(/Longest losing streak: 3/);
  });

  it('context pack carries engine output, freshness and missing-data notes, trimmed to budget', () => {
    const full = buildContextPack({ report, signals: [], journal, strategies: [], backtests: [], timezone: 'UTC' });
    expect((full.pack.analysis as any).decision).toBe(report.decision);
    expect((full.pack.analysis as any).confidenceScore.note).toMatch(/NOT a win probability/);
    expect((full.pack.market as any).timestamp).toBeTruthy();
    expect(full.pack.missingData).toEqual(expect.arrayContaining(['No saved backtests.']));
    const small = buildContextPack({ report, signals: [], journal, strategies: [], backtests: [], timezone: 'UTC' }, 4000);
    expect(small.trimmed.length).toBeGreaterThan(0);
    expect(small.chars).toBeLessThan(full.chars);
  });

  it('rule-based answers use real data and refuse to guess without it', () => {
    expect(answerAssistant('Analyze XAUUSD right now', null, [], {}, 'No market data')).toMatch(/No analysis is available/);
    expect(answerAssistant('Why am I losing money?', null, [], { journal })).toMatch(/Longest losing streak/);
    const h1 = answerAssistant('What is the current H1 trend?', report, []);
    expect(h1).toMatch(/### H1/);
    expect(answerAssistant('Find support and resistance', report, [])).toMatch(/\| TF \| Nearest support/);
    expect(answerAssistant('Explain my backtest results', report, [], {})).toMatch(/No saved backtests/);
    const stale = analyze(set, snapshotAt(set, asOf, false), mergeConfig({}), { asOf });
    expect(answerAssistant('Should I buy or sell?', stale, [])).toMatch(/Data warning/);
  });
});

describe('markdown parser', () => {
  it('parses headings, lists, tables and code fences without HTML', () => {
    const md = '### Title\n\n- a\n- **b**\n\n| A | B |\n|---|--:|\n| 1 | 2 |\n\n```ts\nconst x = "<script>";\n```\n\n<img src=x onerror=alert(1)>';
    const b = parseMarkdown(md);
    expect(b.map((x) => x.t)).toEqual(['h', 'ul', 'table', 'code', 'p']);
    const t = b[2] as any;
    expect(t.head).toEqual(['A', 'B']);
    expect(t.align[1]).toBe('right');
    expect((b[3] as any).text).toContain('<script>'); // kept as text, rendered inside <code>
  });
});
