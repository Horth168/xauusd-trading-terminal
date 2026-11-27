import { Checkbox, Field, Select, SwitchRow } from '../../components/ui';
import { useAiConfigLoaded } from '../client';
import { BUILTIN_AI_STRATEGIES } from '../strategies';
import { useScripts } from '../../indicators/registry';
import { MTF_ROLES, type AiConfig } from '../config';
import type { AnalysisTf } from '../types';

const TFS: AnalysisTf[] = ['D1', 'H4', 'H1', 'M15', 'M5', 'M1'];

/** AI analyst configuration, saved to Firestore (settings/ai) and used by both the app and the scanner. */
export function AiSettingsPanel() {
  const { cfg, save } = useAiConfigLoaded();
  const scripts = useScripts((s) => s.scripts.filter((x) => x.kind === 'strategy'));
  const num = (k: keyof AiConfig, v: string) => save({ [k]: Number(v) } as Partial<AiConfig>);
  const per = (k: keyof AiConfig['periods'], v: string) => save({ periods: { ...cfg.periods, [k]: Math.max(1, Math.round(Number(v))) } });
  const strat = (id: string, enabled: boolean) => save({ strategies: { ...cfg.strategies, [id]: { enabled } } });
  return (
    <section className="card space-y-5 p-4 md:p-5">
      <div>
        <h2 className="font-semibold text-ink-100">AI analyst</h2>
        <p className="mt-0.5 text-xs leading-relaxed text-ink-400">Rules used for every analysis, signal, notification and AI backtest. Saved to your account and picked up by the scanner automatically.</p>
      </div>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        <Field label="Entry timeframe"><Select<AiConfig['entryTf']> label="Entry timeframe" value={cfg.entryTf} onChange={(v) => save({ entryTf: v })} options={[{ value: 'M1', label: 'M1', hint: '1 minute' }, { value: 'M5', label: 'M5', hint: '5 minutes' }, { value: 'M15', label: 'M15', hint: '15 minutes' }]} /></Field>
        <Field label="Minimum confidence score" hint="0–100 rule checklist, not a probability"><input type="number" className="input" min={40} max={100} value={cfg.minScore} onChange={(e) => num('minScore', e.target.value)} /></Field>
        <Field label="Minimum risk : reward"><input type="number" step={0.5} min={1} className="input" value={cfg.minRR} onChange={(e) => num('minRR', e.target.value)} /></Field>
        <Field label="ATR stop multiplier"><input type="number" step={0.1} min={0.5} className="input" value={cfg.atrSlMult} onChange={(e) => num('atrSlMult', e.target.value)} /></Field>
        <Field label="Max stop width (ATR)"><input type="number" step={0.5} min={1} className="input" value={cfg.maxSlAtr} onChange={(e) => num('maxSlAtr', e.target.value)} /></Field>
        <Field label="Maximum spread ($)" hint="0.40 = 40 pts on XAUUSDm"><input type="number" step={0.05} min={0} className="input" value={cfg.maxSpread} onChange={(e) => num('maxSpread', e.target.value)} /></Field>
        <Field label="Signal expiry (candles)"><input type="number" min={1} className="input" value={cfg.expiryBars} onChange={(e) => num('expiryBars', e.target.value)} /></Field>
        <Field label="Trigger window (candles)"><input type="number" min={1} max={10} className="input" value={cfg.triggerLookback} onChange={(e) => num('triggerLookback', e.target.value)} /></Field>
        <Field label="Scan every (seconds)"><input type="number" min={10} className="input" value={cfg.scanIntervalSec} onChange={(e) => num('scanIntervalSec', e.target.value)} /></Field>
      </div>
      <div>
        <span className="label">Multi-timeframe roles</span>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {MTF_ROLES.filter((r) => r.key !== 'entry').map((r) => (
            <div key={r.key} className="min-w-0"><span className="mb-1 block break-words text-[11px] leading-snug text-ink-400">{r.label}</span>
              <Select<AnalysisTf> label={r.label} value={cfg.mtf[r.key]} onChange={(v) => save({ mtf: { ...cfg.mtf, [r.key]: v } })} options={TFS.map((tf) => ({ value: tf, label: tf }))} />
            </div>
          ))}
        </div>
        <p className="mt-1.5 text-[11px] leading-relaxed text-ink-400">Default: D1 overall direction → H4 major structure → H1 trading bias → M15 setup → entry timeframe ({cfg.entryTf}).</p>
      </div>
      <div>
        <span className="label">Indicator periods</span>
        <div className="grid grid-cols-3 gap-2 sm:grid-cols-5">
          {(['emaFast', 'emaSlow', 'stochK', 'stochSmooth', 'stochD', 'cci', 'atr', 'rsi', 'adx'] as const).map((k) => (
            <label key={k} className="block min-w-0"><span className="mb-1 block truncate text-[11px] text-ink-400" title={k}>{k}</span><input type="number" inputMode="numeric" min={1} className="input py-1.5 font-mono" value={cfg.periods[k]} onChange={(e) => per(k, e.target.value)} /></label>
          ))}
        </div>
      </div>
      <div>
        <span className="label">Strategies</span>
        <div className="space-y-2">
          {[...BUILTIN_AI_STRATEGIES.map((s) => ({ id: s.id, name: s.name, d: s.description })), ...scripts.map((s) => ({ id: `custom:${s.id}`, name: `${s.name} (my script)`, d: 'Custom XTS strategy' }))].map((s) => {
            const on = cfg.strategies[s.id]?.enabled ?? !s.id.startsWith('custom:');
            return (
              <Checkbox key={s.id} checked={on} onChange={(v) => strat(s.id, v)} label={<span className="block break-words text-ink-100">{s.name}</span>} hint={<span className="break-words">{s.d}</span>}
                className={`rounded-xl border px-3 py-3 transition-colors duration-200 hover:bg-white/[0.05] ${on ? 'border-gold-500/25 bg-gold-500/[0.05]' : 'border-white/[0.05] bg-white/[0.03]'}`} />
            );
          })}
        </div>
      </div>
      <div>
        <span className="label">Sessions</span>
        <div className="grid grid-cols-1 gap-2 min-[400px]:grid-cols-3">
          {(['asia', 'london', 'newyork'] as const).map((k) => (
            <Checkbox key={k} checked={cfg.sessions[k]} onChange={(v) => save({ sessions: { ...cfg.sessions, [k]: v } })} label={k === 'newyork' ? 'New York' : k[0].toUpperCase() + k.slice(1)}
              className={`items-center rounded-xl border px-3 transition-colors duration-200 hover:bg-white/[0.05] ${cfg.sessions[k] ? 'border-gold-500/25 bg-gold-500/[0.05]' : 'border-white/[0.05] bg-white/[0.03]'}`} />
          ))}
        </div>
      </div>
      <Field label="AI explanation model" hint="Rule-based answers always work. A model adds natural-language explanations (needs ANTHROPIC_API_KEY on Vercel).">
        <Select<AiConfig['ai']['provider']> label="AI explanation model" value={cfg.ai.provider} onChange={(v) => save({ ai: { ...cfg.ai, provider: v } })}
          options={[{ value: 'none', label: 'Rule-based only', hint: 'Deterministic explanations, always available' }, { value: 'anthropic', label: 'Anthropic Claude', hint: 'Natural-language explanations' }]} />
      </Field>
      <div className="border-t border-white/5 pt-2"><SwitchRow checked={cfg.allowFormingCandle} onChange={(v) => save({ allowFormingCandle: v })} label="Allow signals from the still-forming candle" hint="Not recommended — the candle can repaint before it closes." /></div>
    </section>
  );
}
