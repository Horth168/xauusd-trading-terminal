import { Segmented } from '../components/ui';
import { fromLocalInput, toLocalInput } from '../lib/time';
import { PERIODS, type Period } from './stats';

export interface CustomRange { from: number; to: number }

export const defaultCustomRange = (): CustomRange => ({ from: Math.floor(Date.now() / 1000 - 30 * 86400), to: Math.floor(Date.now() / 1000) });

/** Period selector with an inline custom date range (dates are local to `tz`; `to` is exclusive end-of-day). */
export function PeriodPicker({ value, onChange, custom, onCustom, tz, periods }: {
  value: Period; onChange: (p: Period) => void; custom: CustomRange; onCustom: (r: CustomRange) => void; tz: string; periods?: Period[];
}) {
  const opts = PERIODS.filter((p) => !periods || periods.includes(p.id)).map((p) => ({ value: p.id, label: p.label }));
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <div className="min-w-0 max-w-full"><Segmented value={value} onChange={onChange} options={opts} /></div>
      {value === 'custom' && (
        <div className="animate-in flex w-full items-center gap-2 text-xs sm:w-auto">
          <input type="date" aria-label="From date" className="input h-10 min-w-0 flex-1 sm:w-40" value={toLocalInput(custom.from, tz).slice(0, 10)}
            onChange={(e) => e.target.value && onCustom({ ...custom, from: fromLocalInput(`${e.target.value}T00:00`, tz) })} />
          <span className="shrink-0 text-ink-400" aria-hidden>→</span>
          <input type="date" aria-label="To date" className="input h-10 min-w-0 flex-1 sm:w-40" value={toLocalInput(custom.to - 1, tz).slice(0, 10)}
            onChange={(e) => e.target.value && onCustom({ ...custom, to: fromLocalInput(`${e.target.value}T00:00`, tz) + 86400 })} />
        </div>
      )}
    </div>
  );
}
