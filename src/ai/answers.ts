import { providerLabel } from '../market/providers/labels';
/**
 * Deterministic answers to common questions, built only from a stored report and signal history.
 * Used when no LLM is configured, and as the trusted baseline next to LLM answers.
 */
import type { AnalysisReport, SignalRecord } from './types';
import type { JournalPack, LocalExtras } from './assistantTypes';
import { displayStatus } from './signals';

export const PRESET_QUESTIONS = [
  'Analyze XAUUSD right now',
  'What is the current H1 direction?',
  'Is there a valid M5 entry?',
  'Why is the market showing WAIT?',
  'Where is the nearest liquidity?',
  'Has price swept liquidity?',
  'What must happen before a BUY entry?',
  'What must happen before a SELL entry?',
  'Why was the previous signal invalidated?',
  'Explain the SL placement',
  'Is the current entry too late?',
  'Compare the current setup with previous signals',
];

const f = (v: number | undefined | null, d = 2) => (v == null || !Number.isFinite(v) ? 'n/a' : v.toFixed(d));
const utc = (t: number) => new Date(t * 1000).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';

export function dataFooter(r: AnalysisReport): string {
  const src = `${providerLabel(r.market.source)}${r.market.freshness ? `, ${r.market.freshness}` : ''}`;
  return `Data: ${src} · market time ${utc(r.market.updatedAt)} · entry timeframe ${r.entryTf} · last closed candle ${utc(r.barTime)}. Limitation: ${r.limitations[0]}`;
}

export function answerLocally(q: string, r: AnalysisReport, signals: SignalRecord[] = []): string {
  const s = q.toLowerCase();
  const agent = (id: string) => r.agents.find((a) => a.agent === id);
  const lines: string[] = [];
  const conds = (side: 'BUY' | 'SELL') => r.candidates.filter((c) => c.side === side);

  if (/h1|h4|m15|direction|trend|bias/.test(s) && !/analy/.test(s)) {
    const mtf = agent('mtf');
    lines.push(`Timeframe bias: ${(['D1', 'H4', 'H1', 'M15', 'M5'] as const).map((tf) => `${tf} ${r.biases[tf] ?? 'n/a'}`).join(' · ')}.`);
    for (const e of mtf?.evidence ?? []) lines.push(`• ${e.label}: ${e.detail}`);
  } else if (/liquidity|sweep/.test(s)) {
    const smc = agent('smc'), st = agent('structure');
    const pools = r.overlay.pools;
    if (/sweep/.test(s)) {
      const sw = r.overlay.sweeps;
      lines.push(sw.length ? `Recent sweeps on ${r.entryTf}:` : `No liquidity sweep in the recent ${r.entryTf} window.`);
      for (const x of sw.slice(-4)) lines.push(`• ${x.side === 'buy' ? 'Buy-side (highs)' : 'Sell-side (lows)'} swept at ${f(x.level)}, wick to ${f(x.extreme)}, closed back inside (${utc(x.time)}).`);
    } else {
      const price = r.market.bid;
      const sorted = [...pools].sort((a, b) => Math.abs(a.price - price) - Math.abs(b.price - price));
      lines.push(sorted.length ? `Resting liquidity (equal highs/lows not yet taken) nearest to ${f(price)}:` : 'No untaken equal highs/lows in the recent window.');
      for (const p of sorted.slice(0, 4)) lines.push(`• ${p.side === 'buy' ? 'Buy-side above' : 'Sell-side below'}: ${f(p.price)} (${f(Math.abs(p.price - price))} away)`);
    }
    for (const e of [...(smc?.evidence ?? []), ...(st?.evidence ?? [])].filter((e) => /liquidity|sweep/i.test(e.label)).slice(0, 4)) lines.push(`• ${e.label}: ${e.detail}`);
  } else if (/before a (buy|sell)|must happen/.test(s)) {
    const side = /sell/.test(s) ? 'SELL' : 'BUY';
    const c = conds(side);
    lines.push(`For a ${side}, each strategy currently has:`);
    for (const x of c) lines.push(`• ${x.strategy}: ${x.met}/${x.total} conditions met (${x.status.replace('_', ' ').toLowerCase()}).`);
    const missing = r.waitReasons.filter((w) => w.includes(` ${side}:`));
    if (missing.length) { lines.push('Still missing:'); for (const m of missing) lines.push(`• ${m}`); }
    else if (r.decision === side) lines.push(`A ${side} is already confirmed.`);
    lines.push(`Then the plan must reach at least 1:${r.plan ? f(r.plan.rr1, 1) : 'min'} RR without opposing structure in the way, spread within your maximum, and evidence ≥ ${r.minScore}/100.`);
  } else if (/invalidated|previous signal/.test(s) && !/compare/.test(s)) {
    const prev = signals.find((x) => x.status === 'INVALIDATED' || x.status === 'EXPIRED' || ['SL_HIT', 'AMBIGUOUS'].includes(x.outcome));
    if (!prev) lines.push('No previous signal has been invalidated or expired yet.');
    else lines.push(`${prev.side} signal from ${utc(prev.createdAt)} (${prev.strategyName}) → ${prev.status === 'CONFIRMED' ? prev.outcome.replace('_', ' ') : prev.status}: ${prev.statusReason}. Its invalidation rule was: ${prev.plan.invalidation}`);
  } else if (/sl|stop/.test(s)) {
    if (!r.plan) lines.push('There is no active trade plan, so no stop has been calculated. The stop is computed only when a strategy has its core conditions in place.');
    else { lines.push(`Stop loss ${f(r.plan.sl)} — ${r.plan.slMethod}.`); for (const c of r.plan.calc) lines.push(`• ${c}`); }
  } else if (/late|chas/.test(s)) {
    if (!r.plan) lines.push('No entry is planned right now, so there is nothing to chase. Waiting is the default.');
    else {
      const cur = r.plan.side === 'BUY' ? r.market.ask : r.market.bid;
      const run = (cur - r.plan.entryRef) * (r.plan.side === 'BUY' ? 1 : -1);
      lines.push(`Current ${r.plan.side === 'BUY' ? 'ask' : 'bid'} ${f(cur)} vs planned entry ${f(r.plan.entryLow)}–${f(r.plan.entryHigh)}: ${run <= 0 ? 'price is still at or better than the entry.' : `price has moved ${f(run)} (${(run / r.plan.risk).toFixed(2)}R) past the entry.`} ${run > 0.5 * r.plan.risk ? 'That is late — the rules reject entries more than 0.5R past the zone. Do not chase.' : 'Still within the allowed 0.5R.'}`);
    }
  } else if (/compare/.test(s)) {
    const recent = signals.slice(0, 5);
    lines.push(`Current: ${r.decision} (${r.status.replace('_', ' ').toLowerCase()}), evidence ${r.score.total}/100.`);
    if (!recent.length) lines.push('No previous signals stored yet.');
    for (const x of recent) lines.push(`• ${utc(x.createdAt)} ${x.side} ${x.strategyName}: score ${x.score.total}, RR 1:${f(x.plan.rr1, 1)} → ${displayStatus(x)}`);
  } else if (/valid|entry/.test(s) && !/analy/.test(s)) {
    if (r.decision !== 'WAIT' && r.plan) lines.push(`Yes — ${r.decision} on ${r.entryTf} via ${r.strategyName}: entry ${f(r.plan.entryLow)}–${f(r.plan.entryHigh)}, SL ${f(r.plan.sl)}, TP1 ${f(r.plan.tp1)}, TP2 ${f(r.plan.tp2)}, RR 1:${f(r.plan.rr1, 2)}, evidence ${r.score.total}/100.`);
    else { lines.push(`No — the decision is WAIT (${r.status.replace('_', ' ').toLowerCase()}).`); for (const w of r.waitReasons.slice(0, 5)) lines.push(`• ${w}`); }
  } else if (/wait/.test(s)) {
    if (r.decision !== 'WAIT') lines.push(`The current decision is ${r.decision}, not WAIT.`);
    else { lines.push('WAIT is the default unless every mandatory rule is satisfied. Right now:'); for (const w of r.waitReasons.slice(0, 6)) lines.push(`• ${w}`); }
  } else {
    // full analysis
    lines.push(r.decision !== 'WAIT' && r.plan
      ? `${r.decision} — ${r.strategyName} on ${r.entryTf}. Entry ${f(r.plan.entryLow)}–${f(r.plan.entryHigh)}, SL ${f(r.plan.sl)}, TP1 ${f(r.plan.tp1)}, TP2 ${f(r.plan.tp2)}, TP3 ${f(r.plan.tp3)} (RR 1:${f(r.plan.rr1, 2)} / 1:${f(r.plan.rr2, 2)}). Confidence score ${r.score.total}/100 (rule-based).`
      : `WAIT (${r.status.replace('_', ' ').toLowerCase()}). ${r.waitReasons[0] ?? ''}`);
    lines.push(`Price: bid ${f(r.market.bid)}, ask ${f(r.market.ask)}, spread ${f(r.market.spread)}.`);
    for (const a of r.agents.filter((x) => x.agent !== 'reviewer')) lines.push(`• ${a.title}: ${a.summary}`);
    if (r.reasonsAgainst.length) { lines.push('Against / risks:'); for (const x of r.reasonsAgainst.slice(0, 4)) lines.push(`• ${x}`); }
  }
  lines.push('', dataFooter(r));
  return lines.join('\n');
}

// =====================================================================================================
// AUREX AI Assistant: deterministic, data-grounded answers (markdown). Used as the offline fallback and as the
// trusted baseline next to model answers. Every number comes from the report, signals, journal or backtests.
// =====================================================================================================

/** The 15 suggested questions of the AUREX AI Assistant. */
export const ASSISTANT_QUESTIONS = [
  'Analyze XAUUSD right now',
  'Should I buy or sell?',
  'What is the current H1 trend?',
  'Analyze the M5 chart',
  'Find support and resistance',
  'Is there a liquidity sweep?',
  'Explain this BUY signal',
  'Why is this setup invalid?',
  'Analyze my trading strategy',
  'Improve my EMA strategy',
  'Compare two strategies',
  'Explain my backtest results',
  'Why am I losing money?',
  'What trading mistakes am I making?',
  'Analyze my monthly trading performance',
];

const TFS = ['D1', 'H4', 'H1', 'M15', 'M5', 'M1'] as const;
const money = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? `${v < 0 ? '−' : ''}$${Math.abs(v).toFixed(2)}` : String(v ?? 'n/a'));
const cell = (v: unknown) => String(v ?? 'n/a').replace(/\|/g, '/');
const table = (head: string[], rows: unknown[][]) => [`| ${head.join(' | ')} |`, `| ${head.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)].join('\n');

function noReport(reason?: string | null) {
  return `**No analysis is available right now.**${reason ? ` ${reason}` : ''}\n\nConnect a market-data provider with candles (Twelve Data or Pyth) in Settings → Market data, then ask again. I will not guess prices or levels without data.`;
}

function freshnessNote(r: AnalysisReport): string {
  if (r.market.fresh) return '';
  return `\n\n> **Data warning:** market data is ${r.market.freshness ?? 'not fresh'}${r.market.ageSec != null ? ` (${Math.round(r.market.ageSec)}s old)` : ''}. No entry can be confirmed from it; the decision is WAIT.`;
}

function mtfTableMd(r: AnalysisReport): string {
  if (r.mtf?.length) {
    return table(['TF', 'Role', 'Bias', 'Structure', 'Last break', 'Support', 'Resistance', 'EMA stack', 'RSI', 'ADX'], r.mtf.map((m) => [
      m.tf, m.role, m.bias, m.trendLabel, m.lastEvent ? `${m.lastEvent.kind} ${m.lastEvent.direction} @ ${f(m.lastEvent.level)}` : 'none',
      f(m.support), f(m.resistance), m.emaStack, f(m.rsi, 1), f(m.adx, 1),
    ]));
  }
  return table(['TF', 'Bias'], TFS.filter((tf) => r.biases[tf]).map((tf) => [tf, r.biases[tf]]));
}

function planMd(p: NonNullable<AnalysisReport['plan']>): string {
  return table(['Entry', 'Stop loss', 'TP1', 'TP2', 'TP3', 'RR'], [[
    p.entryLow === p.entryHigh ? f(p.entryLow) : `${f(p.entryLow)}–${f(p.entryHigh)}`, f(p.sl), f(p.tp1), f(p.tp2), f(p.tp3),
    `1:${f(p.rr1)} / 1:${f(p.rr2)}${p.rr3 != null ? ` / 1:${f(p.rr3)}` : ''}`,
  ]]);
}

function tfOf(q: string): (typeof TFS)[number] | null {
  const m = /\b(d1|daily|h4|h1|m15|m5|m1)\b/i.exec(q);
  if (!m) return null;
  const v = m[1].toUpperCase();
  return (v === 'DAILY' ? 'D1' : v) as (typeof TFS)[number];
}

function journalAnswer(q: string, j: JournalPack | null | undefined): string {
  if (!j || !j.trades) return '**No journal trades are recorded yet**, so I cannot analyse your performance. Add trades in the Journal (manually or by CSV import) and ask again.';
  const a = j.allTime;
  const lines: string[] = [];
  if (/month/.test(q)) {
    lines.push('### Monthly trading performance (from your journal)');
    lines.push(table(['Month', 'Net P&L'], j.monthly.slice(-12).map((m) => [m.month, money(m.net)])));
    if (j.thisMonth) lines.push('', `**This month:** ${j.thisMonth.trades} trades, win rate ${j.thisMonth.winRatePct}%, net ${money(j.thisMonth.netPnl)}, costs ${money(j.thisMonth.costs)}, profit factor ${j.thisMonth.profitFactor}.`);
    if (j.lastMonth) lines.push(`**Last month:** ${j.lastMonth.trades} trades, win rate ${j.lastMonth.winRatePct}%, net ${money(j.lastMonth.netPnl)}.`);
  } else {
    lines.push('### What your journal shows');
    lines.push(table(['Trades', 'Win rate', 'Net P&L', 'Avg win', 'Avg loss', 'Profit factor', 'Max drawdown', 'Costs'], [[a.trades, `${a.winRatePct}%`, money(a.netPnl), money(a.avgWin), money(a.avgLoss), a.profitFactor, money(a.maxDrawdown), money(a.costs)]]));
  }
  if (j.observations.length) { lines.push('', '**Observations (computed from your trades):**'); for (const o of j.observations) lines.push(`- ${o}`); }
  else lines.push('', 'No rule-based warning signs were found (stops recorded, losses not larger than wins, no over-trading days).');
  const worstStrat = [...j.byStrategy].filter((g) => g.count >= 2).sort((x, y) => x.pnl - y.pnl)[0];
  if (worstStrat && /losing|mistake|why/.test(q)) lines.push('', `Weakest strategy tag by net P&L: **${worstStrat.key}** (${worstStrat.count} trades, ${money(worstStrat.pnl)}, win rate ${worstStrat.winRate.toFixed(0)}%).`);
  if (j.bySession.some((g) => g.count)) lines.push('', table(['Session', 'Trades', 'Net', 'Win %'], j.bySession.filter((g) => g.count).map((g) => [g.key, g.count, money(g.pnl), g.winRate.toFixed(0)])));
  lines.push('', '_Journal figures are your recorded trades only; deposits/withdrawals are excluded from trading P&L. This is analysis, not financial advice._');
  return lines.join('\n');
}

function strategyAnswer(q: string, x: LocalExtras): string {
  const j = x.journal, bts = x.backtests ?? [], strats = x.strategies ?? [];
  const lines: string[] = [];
  if (/ema/.test(q)) {
    const emaBt = bts.filter((b) => /ema/i.test(`${b.name} ${b.strategy}`));
    const emaJ = j?.byStrategy.filter((g) => /ema/i.test(g.key)) ?? [];
    lines.push('### Your EMA strategy: what the data says');
    if (!emaBt.length && !emaJ.length) lines.push('I found no saved backtest or journal trades tagged with "EMA". Run the EMA strategy in the Backtester (save the result) or tag journal trades with the strategy name, then ask again.');
    if (emaBt.length) lines.push(table(['Backtest', 'TF', 'Params', 'Key stats'], emaBt.map((b) => [b.name, b.tf, JSON.stringify(b.params).slice(0, 60), Object.entries(b.stats).slice(0, 5).map(([k, v]) => `${k} ${v}`).join(', ')])));
    if (emaJ.length) lines.push('', table(['Journal tag', 'Trades', 'Net', 'Win %'], emaJ.map((g) => [g.key, g.count, money(g.pnl), g.winRate.toFixed(0)])));
    lines.push('', '**Rule-based ways to test an improvement (verify each in the Backtester before using it):**',
      '- Add a higher-timeframe filter: only take trades in the direction of the H1/H4 bias (the AUREX engine requires this for trend setups).',
      '- Require ADX ≥ 20 to avoid EMA crosses in ranging markets.',
      '- Place the stop beyond the last confirmed swing with an ATR buffer instead of a fixed distance, and require at least 1:2 RR.',
      '- Compare results in-sample vs out-of-sample and with walk-forward validation to avoid over-fitting.');
    return lines.join('\n');
  }
  if (/compare/.test(q)) {
    lines.push('### Strategy comparison (your real data)');
    const groups = (j?.byStrategy ?? []).filter((g) => g.count > 0);
    if (groups.length >= 2) lines.push('**Journal, by strategy tag:**', table(['Strategy', 'Trades', 'Net', 'Win %'], groups.slice(0, 6).map((g) => [g.key, g.count, money(g.pnl), g.winRate.toFixed(0)])));
    if (bts.length >= 2) {
      const keys = [...new Set(bts.flatMap((b) => Object.keys(b.stats)))].filter((k) => /net|profit|win|drawdown|trades|expect|factor/i.test(k)).slice(0, 6);
      lines.push('', '**Saved backtests:**', table(['Backtest', 'TF', ...keys], bts.slice(0, 6).map((b) => [b.name, b.tf, ...keys.map((k) => b.stats[k])])));
    }
    if (groups.length < 2 && bts.length < 2) lines.push('I need at least two strategies with data: tag your journal trades with strategy names, or save two backtests, then ask again.');
    lines.push('', '_Different periods, timeframes and sample sizes make results hard to compare; prefer backtests over the same dates._');
    return lines.join('\n');
  }
  lines.push('### Your trading strategies');
  if (strats.length) lines.push(table(['Name', 'TF', 'RR', 'Entry rule'], strats.map((s) => [s.name, s.timeframe, s.rr, (s.entry ?? '').slice(0, 80)])));
  else lines.push('No strategies are saved on the Strategies page yet.');
  if (j?.byStrategy.length) lines.push('', '**Journal results by strategy tag:**', table(['Strategy', 'Trades', 'Net', 'Win %'], j.byStrategy.slice(0, 8).map((g) => [g.key, g.count, money(g.pnl), g.winRate.toFixed(0)])));
  if (bts.length) lines.push('', `${bts.length} saved backtest(s) available; ask "Explain my backtest results" for details.`);
  return lines.join('\n');
}

function backtestAnswer(x: LocalExtras): string {
  const bts = x.backtests ?? [];
  if (!bts.length) return '**No saved backtests found.** Run one in the Backtester and press Save, then ask again.';
  const lines = ['### Your saved backtests'];
  for (const b of bts.slice(0, 4)) {
    lines.push('', `**${b.name}** (${b.strategy}, ${b.tf}${b.from ? `, ${b.from.slice(0, 10)} → ${(b.to ?? '').slice(0, 10)}` : ''})`);
    lines.push(table(['Metric', 'Value'], Object.entries(b.stats).slice(0, 12)));
  }
  lines.push('', '_Backtests use historical candles and assumptions (spread, fills). Past results do not guarantee future results; check the out-of-sample and walk-forward panels._');
  return lines.join('\n');
}

function explainSignal(q: string, r: AnalysisReport | null, signals: SignalRecord[]): string {
  const side = /sell/.test(q) ? 'SELL' : /buy/.test(q) ? 'BUY' : null;
  if (r && r.decision !== 'WAIT' && r.plan && (!side || r.decision === side)) {
    const lines = [`### Current ${r.decision} signal: ${r.strategyName} (${r.entryTf})`, planMd(r.plan), '', `**Confidence score:** ${r.score.total}/100 (minimum ${r.minScore}). This is a rule-based evidence checklist, not a win probability.`];
    if (r.confirmations?.length) { lines.push('', '**Confirmations (all mandatory rules met):**'); for (const c of r.confirmations.slice(0, 10)) lines.push(`- ${c}`); }
    if (r.reasonsAgainst.length) { lines.push('', '**Risks:**'); for (const c of r.reasonsAgainst.slice(0, 5)) lines.push(`- ${c}`); }
    lines.push('', `**Invalidation:** ${r.plan.invalidation}`);
    lines.push('', '**How the prices were calculated:**'); for (const c of r.plan.calc) lines.push(`- ${c}`);
    return lines.join('\n');
  }
  const s = signals.find((x) => !side || x.side === side);
  if (!s) return `There is no ${side ?? ''} signal to explain: the current decision is ${r?.decision ?? 'unavailable'} and no ${side ?? ''} signal is stored.`.replace(/\s+/g, ' ');
  const lines = [`### Last ${s.side} signal: ${s.strategyName} (${s.entryTf}), ${utc(s.createdAt)}`, `Status: **${displayStatus(s)}**${s.statusReason ? `: ${s.statusReason}` : ''}`, '', planMd(s.plan), '', `Confidence score at the time: ${s.score.total}/100 (rule-based, not a win probability).`];
  const conf = s.confirmations?.length ? s.confirmations : s.reasonsFor;
  if (conf.length) { lines.push('', '**Why it was valid:**'); for (const c of conf.slice(0, 8)) lines.push(`- ${c}`); }
  lines.push('', `**Invalidation:** ${s.plan.invalidation}`);
  return lines.join('\n');
}

/** AUREX assistant answer in markdown. `r` may be null (no market data); journal/backtest questions still work. */
export function answerAssistant(q: string, r: AnalysisReport | null, signals: SignalRecord[] = [], extras: LocalExtras = {}, noReportReason?: string | null): string {
  const s = q.toLowerCase();
  if (/losing money|mistake|monthly|my (trading )?performance|win rate|my trades|journal|drawdown/.test(s) && !/signal|backtest/.test(s)) return journalAnswer(s, extras.journal);
  if (/backtest/.test(s)) return backtestAnswer(extras);
  if (/strateg/.test(s) && /my|compare|improve/.test(s)) return strategyAnswer(s, extras);
  if (/explain .*(signal|buy|sell)|this (buy|sell)/.test(s)) return explainSignal(s, r, signals) + (r ? `\n\n${dataFooter(r)}` : '');
  if (!r) return noReport(noReportReason);
  const foot = `${freshnessNote(r)}\n\n_${dataFooter(r)}_`;

  if (/should i (buy|sell)|buy or sell/.test(s)) {
    const lines = [r.decision !== 'WAIT' && r.plan
      ? `The rule engine currently shows a **confirmed ${r.decision}** (${r.strategyName}, ${r.entryTf}). The decision to trade, and the position size, are yours.`
      : `The rule engine says **WAIT**: no setup meets every mandatory rule right now.`];
    if (r.plan && r.decision !== 'WAIT') lines.push('', planMd(r.plan));
    else for (const w of r.waitReasons.slice(0, 5)) lines.push(`- ${w}`);
    lines.push('', `Higher-timeframe direction (${r.mtf?.[0]?.tf ?? 'D1'}): **${r.htfDirection ?? 'n/a'}**. Confidence score ${r.score.total}/100 (rule-based checklist, not a probability).`, '', '_AUREX never places trades. This is analysis, not financial advice._');
    return lines.join('\n') + foot;
  }
  if (/invalid|why .*wait|why is this setup/.test(s)) {
    const lines: string[] = [];
    if (r.decision !== 'WAIT') lines.push(`The current ${r.decision} setup is valid: every mandatory rule is met.`);
    else { lines.push('### Why the setup is not valid (WAIT)'); for (const w of r.waitReasons.slice(0, 8)) lines.push(`- ${w}`); }
    const near = r.candidates.filter((c) => c.status === 'SETUP_FORMING');
    if (near.length) lines.push('', table(['Strategy', 'Side', 'Conditions met', 'Status'], near.map((c) => [c.strategy, c.side, `${c.met}/${c.total}`, 'forming'])));
    const prev = signals.find((x) => x.status === 'INVALIDATED' || x.outcome === 'CANCELLED');
    if (prev) lines.push('', `Last invalidated signal: ${prev.side} ${prev.strategyName} (${utc(prev.createdAt)}): ${prev.statusReason ?? 'n/a'}.`);
    return lines.join('\n') + foot;
  }
  if (/support|resistance|s\/r|key levels/.test(s)) {
    const rows = (r.mtf ?? []).map((m) => [m.tf, f(m.support), f(m.resistance), f(m.lastClose)]);
    const lines = ['### Support and resistance (clustered confirmed swings)'];
    if (rows.length) lines.push(table(['TF', 'Nearest support', 'Nearest resistance', 'Last close'], rows));
    if (r.overlay.levels.length) lines.push('', `**${r.overlay.tf} levels:**`, table(['Level', 'Type', 'Touches'], r.overlay.levels.map((l) => [f(l.price), l.kind, l.touches])));
    lines.push('', `Current bid ${f(r.market.bid)}. Levels come from swing clusters (tolerance 0.25 ATR) on closed candles.`);
    return lines.join('\n') + foot;
  }
  const atf = /analy[sz]e (the )?(d1|daily|h4|h1|m15|m5|m1)/.test(s) || /(trend|direction|bias)/.test(s) ? tfOf(s) : null;
  if (atf) {
    const row = r.mtf?.find((m) => m.tf === atf);
    if (!row) return `No ${atf} data is part of the current analysis (the analysed timeframes are ${(r.mtf ?? []).map((m) => m.tf).join(', ') || 'unknown'}).` + foot;
    const lines = [`### ${atf} (${row.role})`, table(['Bias', 'Structure', 'Last break', 'Support', 'Resistance', 'EMA stack', 'RSI', 'ADX', 'ATR'], [[row.bias, row.trendLabel, row.lastEvent ? `${row.lastEvent.kind} ${row.lastEvent.direction} @ ${f(row.lastEvent.level)}` : 'none', f(row.support), f(row.resistance), row.emaStack, f(row.rsi, 1), f(row.adx, 1), f(row.atr)]])];
    if (row.insufficient) lines.push('', `> Only ${row.bars} closed ${atf} candles: this read is less reliable.`);
    if (atf === r.entryTf) {
      const ind = r.agents.find((a) => a.agent === 'indicators'), smc = r.agents.find((a) => a.agent === 'smc');
      if (ind) { lines.push('', '**Indicators:**'); for (const e of ind.evidence) lines.push(`- ${e.label}: ${e.detail}`); }
      if (smc) { lines.push('', '**Smart Money Concepts:**'); for (const e of smc.evidence.slice(0, 10)) lines.push(`- ${e.label}: ${e.detail}`); }
      lines.push('', `Decision on ${atf}: **${r.decision}** (${r.status.replace('_', ' ').toLowerCase()}).`);
    }
    return lines.join('\n') + foot;
  }
  if (/analy[sz]e xauusd|right now|full analysis|overview/.test(s) || !/liquidity|sweep|before a|must happen|previous|sl|stop|late|chas|compare|valid|entry|wait/.test(s)) {
    const lines = [`### XAUUSD: **${r.decision}** (${r.status.replace('_', ' ').toLowerCase()})`];
    if (r.plan && r.decision !== 'WAIT') lines.push(planMd(r.plan), '', `Strategy: ${r.strategyName} on ${r.entryTf}.`);
    else for (const w of r.waitReasons.slice(0, 4)) lines.push(`- ${w}`);
    lines.push('', `**Confidence score:** ${r.score.total}/100 (min ${r.minScore}): rule-based checklist, not a win probability.`);
    lines.push('', '**Multi-timeframe view:**', mtfTableMd(r));
    lines.push('', `Price: bid ${f(r.market.bid)}, ask ${f(r.market.ask)}, spread ${f(r.market.spread)}${r.market.spreadAssumed ? ' (assumed)' : ''}.`);
    if (r.reasonsAgainst.length) { lines.push('', '**Risks:**'); for (const x of r.reasonsAgainst.slice(0, 4)) lines.push(`- ${x}`); }
    return lines.join('\n') + foot;
  }
  // remaining classic questions (liquidity, sweeps, SL, late entry, …)
  return answerLocally(q, r, signals).replace(/\n• /g, '\n- ') + freshnessNote(r);
}
