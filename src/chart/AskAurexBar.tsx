import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Bell, Sparkles } from 'lucide-react';
import { QuickAlertSheet, chartQuestion } from './ChartSheets';

/**
 * "Ask AUREX about this chart…" — opens the assistant with a pre-filled question for this timeframe (the user still
 * presses Send there). The bell opens a quick price alert at the current price.
 */
export function AskAurexBar({ tf }: { tf: string }) {
  const navigate = useNavigate();
  const [alertOpen, setAlertOpen] = useState(false);
  return (
    <div className="flex shrink-0 items-center gap-2 bg-ink-950 px-3 pb-2 pt-1.5">
      <button
        onClick={() => navigate(`/assistant?q=${encodeURIComponent(chartQuestion(tf))}`)}
        className="flex h-11 min-w-0 flex-1 items-center gap-2.5 rounded-full border border-white/[0.08] bg-white/[0.04] pl-3.5 pr-4 text-left transition-all duration-150 active:scale-[0.98] active:bg-white/[0.07]"
        aria-label="Ask AUREX about this chart"
      >
        <Sparkles size={17} className="shrink-0 text-gold-300" strokeWidth={2} />
        <span className="min-w-0 truncate text-[14px] text-ink-400">Ask AUREX about this chart…</span>
      </button>
      <button
        onClick={() => setAlertOpen(true)}
        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full border border-white/[0.08] bg-white/[0.04] text-ink-200 transition-all duration-150 active:scale-90 active:bg-white/[0.08]"
        aria-label="Create price alert" title="Price alert"
      >
        <Bell size={19} strokeWidth={1.9} />
      </button>
      <QuickAlertSheet open={alertOpen} onClose={() => setAlertOpen(false)} />
    </div>
  );
}
