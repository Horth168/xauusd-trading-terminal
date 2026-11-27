import { useEffect, useRef, useState } from 'react';
import { Layers } from 'lucide-react';
import { Switch } from '../components/ui';
import { AI_LAYERS, useAiOverlay } from '../ai/ui/overlayStore';

/** Toggle list of AI chart layers (shared by the desktop popover and the mobile sheet). */
export function AiLayersList({ large = false }: { large?: boolean }) {
  const layers = useAiOverlay((s) => s.layers);
  const toggle = useAiOverlay((s) => s.toggleLayer);
  const setAll = useAiOverlay((s) => s.setAllLayers);
  const allOn = AI_LAYERS.every((l) => layers[l.id]);
  return (
    <div>
      <div className={`grid gap-1 ${large ? 'grid-cols-1' : ''}`}>
        {AI_LAYERS.map((l) => {
          const on = layers[l.id];
          return (
            <div
              key={l.id}
              role="presentation"
              onClick={() => toggle(l.id)}
              className={`flex w-full cursor-pointer select-none items-center gap-2.5 rounded-xl px-2 transition-colors ${large ? 'min-h-[48px] text-sm' : 'min-h-[36px] text-xs'} ${on ? 'text-ink-100' : 'text-ink-400'} hover:bg-white/[0.05] active:bg-white/[0.08]`}
            >
              <span className="min-w-0 flex-1 leading-snug">{l.label}</span>
              <span className="shrink-0 font-mono text-[10px] text-ink-400">{l.tag}</span>
              <Switch size={large ? 'md' : 'sm'} checked={on} onChange={() => toggle(l.id)} label={l.label} />
            </div>
          );
        })}
      </div>
      <button className={`mt-1 w-full rounded-xl px-2 text-left text-ink-300 transition-colors hover:bg-white/[0.05] hover:text-gold-300 active:bg-white/[0.08] ${large ? 'h-11 text-sm' : 'h-8 text-xs'}`} onClick={() => setAll(!allOn)}>
        {allOn ? 'Hide all layers' : 'Show all layers'}
      </button>
    </div>
  );
}

/** Compact "AI layers" popover for the desktop chart toolbar. */
export function AiLayersMenu() {
  const [open, setOpen] = useState(false);
  const visible = useAiOverlay((s) => s.visible);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('pointerdown', h);
    window.addEventListener('keydown', k);
    return () => { window.removeEventListener('pointerdown', h); window.removeEventListener('keydown', k); };
  }, [open]);
  return (
    <div ref={ref} className="relative shrink-0">
      <button className={`btn-icon ${open ? 'on' : ''}`} title="AI layers" aria-expanded={open} onClick={() => setOpen((o) => !o)}><Layers size={15} /></button>
      {open && (
        <div className="animate-in absolute right-0 top-full z-50 mt-1 max-h-[70vh] w-72 max-w-[calc(100vw-16px)] overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-ink-850/95 p-1.5 shadow-pop backdrop-blur-xl">
          <div className="flex items-center justify-between px-2 pb-1 pt-0.5">
            <span className="eyebrow">AI layers</span>
            {!visible && <span className="text-[10px] text-ink-400">overlay off</span>}
          </div>
          <AiLayersList />
        </div>
      )}
    </div>
  );
}
