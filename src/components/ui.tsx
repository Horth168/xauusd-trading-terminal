import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { CalendarDays, Check, ChevronDown, Clock3, X } from 'lucide-react';

/* ------------------------------------------------------------------------------------------------
 * AUREX UI primitives. Mobile-first: ≥44px touch targets, bottom sheets on phones, popovers on desktop,
 * 150–340 ms ease-out motion, safe-area aware. Every interactive element has press feedback.
 * ---------------------------------------------------------------------------------------------- */

const isPhone = () => typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches;

/** Lock page scroll while a sheet/modal is open (prevents the iOS background "rubber band"). */
function useScrollLock(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const main = document.querySelector('main');
    const prev = main?.style.overflow;
    if (main) main.style.overflow = 'hidden';
    return () => { if (main) main.style.overflow = prev ?? ''; };
  }, [active]);
}

/** Swipe-down-to-dismiss for bottom sheets (follows the finger, closes past 90px or a fast flick). */
function useSheetDrag(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const start = useRef<{ y: number; t: number } | null>(null);
  const onPointerDown = (e: React.PointerEvent) => {
    if (!isPhone()) return;
    start.current = { y: e.clientY, t: performance.now() };
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!start.current || !ref.current) return;
    const dy = Math.max(0, e.clientY - start.current.y);
    ref.current.style.transition = 'none';
    ref.current.style.transform = `translateY(${dy}px)`;
  };
  const onPointerUp = (e: React.PointerEvent) => {
    if (!start.current || !ref.current) return;
    const dy = e.clientY - start.current.y;
    const v = dy / Math.max(1, performance.now() - start.current.t);
    start.current = null;
    ref.current.style.transition = 'transform 220ms cubic-bezier(0.22,1,0.36,1)';
    if (dy > 90 || v > 0.6) { ref.current.style.transform = 'translateY(100%)'; setTimeout(onClose, 180); }
    else ref.current.style.transform = '';
  };
  return { ref, handle: { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: onPointerUp } };
}

/**
 * Smooth close for portals that are removed by their parent: on unmount, a static copy of the sheet is left in place
 * for ~300 ms and animated out (slide down on phones, fade/scale on desktop) — like a native iOS sheet.
 */
export function useExitGhost(ref: React.RefObject<HTMLElement>, active: boolean) {
  useLayoutEffect(() => {
    if (!active) return;
    const el = ref.current;
    return () => {
      if (!el || !el.isConnected || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const ghost = el.cloneNode(true) as HTMLElement;
      ghost.classList.add('sheet-exit');
      ghost.setAttribute('aria-hidden', 'true');
      ghost.style.pointerEvents = 'none';
      document.body.appendChild(ghost);
      setTimeout(() => ghost.remove(), 320);
    };
  }, [active, ref]);
}

export function Modal({ open, onClose, title, children, wide, footer }: { open: boolean; onClose: () => void; title: ReactNode; children: ReactNode; wide?: boolean; footer?: ReactNode }) {
  useScrollLock(open);
  const { ref, handle } = useSheetDrag(onClose);
  const overlay = useRef<HTMLDivElement>(null);
  useExitGhost(overlay, open);
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [open, onClose]);
  if (!open) return null;
  return createPortal(
    <div ref={overlay} data-sheet-overlay className="animate-fade fixed inset-0 z-[70] flex items-end justify-center bg-black/55 backdrop-blur-[3px] sm:items-center sm:p-6" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} role="dialog" aria-modal="true" data-sheet-panel
        className={`animate-sheet flex max-h-[calc(100dvh-var(--safe-top)-12px)] w-full flex-col rounded-t-[28px] border border-white/10 bg-ink-850 shadow-pop sm:max-h-[88dvh] sm:rounded-2xl ${wide ? 'sm:max-w-4xl' : 'sm:max-w-lg'}`}>
        <div className="flex cursor-grab touch-none justify-center pb-1 pt-2.5 sm:hidden" {...handle}><span className="h-1.5 w-10 rounded-full bg-ink-500/70" /></div>
        <div className="flex items-center justify-between gap-3 px-5 pb-3 pt-1.5 sm:border-b sm:border-white/5 sm:pt-4">
          <h2 className="min-w-0 text-[17px] font-semibold text-ink-100">{title}</h2>
          <button className="btn-icon -mr-2" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 pb-[calc(16px+var(--safe-bottom))] pt-1 sm:pb-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-white/5 px-5 pb-[calc(12px+var(--safe-bottom))] pt-3 sm:pb-3 [&>button]:min-w-[96px]">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function Field({ label, children, hint, className = '' }: { label: string; children: ReactNode; hint?: ReactNode; className?: string }) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className="label">{label}</span>
      {children}
      {hint && <span className="mt-1.5 block text-[11.5px] leading-snug text-ink-400">{hint}</span>}
    </label>
  );
}

export function Stat({ label, value, sub, tone }: { label: string; value: ReactNode; sub?: ReactNode; tone?: 'up' | 'down' | 'gold' | null }) {
  const color = tone === 'up' ? 'text-up' : tone === 'down' ? 'text-down' : tone === 'gold' ? 'text-gold-300' : 'text-ink-100';
  return (
    <div className="card min-w-0 p-3.5 md:p-4">
      <div className="eyebrow">{label}</div>
      <div className={`num mt-1.5 break-words text-lg font-semibold leading-tight md:text-xl ${color}`}>{value}</div>
      {sub && <div className="mt-1 text-[11.5px] leading-snug text-ink-400">{sub}</div>}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3 md:mb-7">
      <div className="min-w-0">
        <h1 className="hidden font-display text-[28px] font-semibold tracking-tight text-ink-100 md:block">{title}</h1>
        {subtitle && <p className="text-sm leading-relaxed text-ink-400 md:mt-1.5">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="card flex flex-col items-center justify-center gap-2 px-6 py-12 text-center text-sm leading-relaxed text-ink-400">{children}</div>;
}

/** Segmented control with a sliding highlight. Scrolls horizontally inside itself if options overflow. */
export function Segmented<T extends string>({ value, options, onChange, full }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; full?: boolean }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [pill, setPill] = useState<{ x: number; w: number } | null>(null);
  useLayoutEffect(() => {
    const el = wrap.current?.querySelector<HTMLButtonElement>(`[data-value="${CSS.escape(String(value))}"]`);
    if (el) {
      setPill({ x: el.offsetLeft, w: el.offsetWidth });
      if (isPhone()) el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
    }
  }, [value, options.length]);
  return (
    <div ref={wrap} role="tablist" className={`relative ${full ? 'flex w-full' : 'inline-flex max-w-full'} overflow-x-auto rounded-xl border border-white/[0.06] bg-ink-900/80 p-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden`}>
      {pill && <span aria-hidden className="absolute bottom-1 top-1 rounded-lg border border-white/[0.08] bg-ink-700 shadow-[0_2px_10px_-4px_rgb(0_0_0/0.5)] transition-all duration-300 ease-[cubic-bezier(.22,1,.36,1)]" style={{ left: pill.x, width: pill.w }} />}
      {options.map((o) => (
        <button key={o.value} data-value={o.value} role="tab" aria-selected={value === o.value}
          className={`relative z-10 min-h-[36px] shrink-0 whitespace-nowrap rounded-lg px-3.5 text-[13px] font-medium transition-colors duration-200 md:min-h-[30px] md:text-xs ${full ? 'flex-1' : ''} ${value === o.value ? 'text-gold-300' : 'text-ink-400 hover:text-ink-100'}`}
          onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

/** iOS-style switch. The knob is anchored left and slides exactly the track width minus its own size. */
export function Switch({ checked, onChange, label, disabled, size = 'md' }: { checked: boolean; onChange: (v: boolean) => void; label?: string; disabled?: boolean; size?: 'sm' | 'md' }) {
  const dims = size === 'sm' ? { w: 'w-9', h: 'h-5', k: 'h-4 w-4', on: 'translate-x-4' } : { w: 'w-[46px]', h: 'h-7', k: 'h-6 w-6', on: 'translate-x-[18px]' };
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} disabled={disabled}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); onChange(!checked); }}
      className={`relative inline-flex ${dims.h} ${dims.w} shrink-0 items-center rounded-full p-0.5 outline-none transition-colors duration-200 focus-visible:ring-4 focus-visible:ring-gold-400/30 disabled:opacity-50 ${checked ? 'bg-[linear-gradient(135deg,#E8CF8F,#C9A45A)]' : 'bg-ink-600/90'}`}>
      <span className={`${dims.k} rounded-full bg-[#fff] shadow-[0_2px_6px_rgb(0_0_0/0.3)] transition-transform duration-300 ease-[cubic-bezier(.34,1.4,.64,1)] ${checked ? dims.on : 'translate-x-0'}`} />
    </button>
  );
}

/** A full row with label/hint on the left and a switch on the right; the whole row is tappable. */
export function SwitchRow({ checked, onChange, label, hint, disabled }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; hint?: ReactNode; disabled?: boolean }) {
  return (
    <div role="presentation" onClick={() => !disabled && onChange(!checked)} className={`flex min-h-[52px] items-center justify-between gap-4 py-2 ${disabled ? 'opacity-50' : 'cursor-pointer'}`}>
      <span className="min-w-0"><span className="block text-sm text-ink-100">{label}</span>{hint && <span className="mt-0.5 block text-xs leading-snug text-ink-400">{hint}</span>}</span>
      <Switch checked={checked} onChange={onChange} disabled={disabled} label={typeof label === 'string' ? label : undefined} />
    </div>
  );
}

/** Styled checkbox (24px box, 44px row). */
export function Checkbox({ checked, onChange, label, hint, disabled, className = '' }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; hint?: ReactNode; disabled?: boolean; className?: string }) {
  const id = useId();
  return (
    <label htmlFor={id} className={`flex min-h-[40px] cursor-pointer select-none items-start gap-3 py-1.5 ${disabled ? 'pointer-events-none opacity-50' : ''} ${className}`}>
      <input id={id} type="checkbox" className="peer sr-only" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span aria-hidden className={`mt-px flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-md border transition-all duration-200 peer-focus-visible:ring-4 peer-focus-visible:ring-gold-400/30 ${checked ? 'scale-100 border-transparent bg-[linear-gradient(135deg,#E8CF8F,#C9A45A)] text-obsidian' : 'border-white/20 bg-ink-900'}`}>
        <Check size={14} strokeWidth={3} className={`transition-all duration-200 ${checked ? 'scale-100 opacity-100' : 'scale-50 opacity-0'}`} />
      </span>
      {(label || hint) && <span className="min-w-0 text-sm leading-snug text-ink-200">{label}{hint && <span className="mt-0.5 block text-xs text-ink-400">{hint}</span>}</span>}
    </label>
  );
}

export interface SelectOption<T> { value: T; label: string; group?: string; hint?: string; disabled?: boolean }

/**
 * Custom select: a bottom sheet with large rows on phones, an anchored popover on desktop. Groups, checkmark on the
 * current value, keyboard navigation (↑ ↓ Home End Enter Esc) and type-ahead. Rendered in a portal so it is never
 * clipped by cards, and never hidden under the Dynamic Island or home indicator.
 */
export function Select<T extends string | number>({ value, onChange, options, label, placeholder = 'Select…', disabled, className = '', size = 'md', title }: {
  value: T | null | undefined; onChange: (v: T) => void; options: SelectOption<T>[]; label?: string; placeholder?: string; disabled?: boolean; className?: string; size?: 'sm' | 'md'; title?: string;
}) {
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState(false);
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; maxH: number; up: boolean } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement | null>(null);
  const typed = useRef({ s: '', t: 0 });
  const listId = useId();
  const current = options.find((o) => o.value === value);
  const enabled = useMemo(() => options.map((o, i) => (o.disabled ? -1 : i)).filter((i) => i >= 0), [options]);
  useScrollLock(open && phone);
  const sheetRef = useRef<HTMLDivElement>(null);
  useExitGhost(sheetRef, open);

  const place = useCallback(() => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const below = window.innerHeight - r.bottom - 12, above = r.top - 12;
    const up = below < 260 && above > below;
    const width = Math.max(r.width, 220);
    const left = Math.min(Math.max(8, r.left), window.innerWidth - width - 8);
    setPos({ left, width, up, top: up ? r.top - 6 : r.bottom + 6, maxH: Math.min(360, (up ? above : below) - 4) });
  }, []);

  const openIt = () => {
    if (disabled) return;
    setPhone(isPhone());
    const i = Math.max(0, options.findIndex((o) => o.value === value));
    setActive(i);
    place();
    setOpen(true);
  };
  const close = (refocus = true) => { setOpen(false); if (refocus) btn.current?.focus({ preventScroll: true }); };
  const pick = (o: SelectOption<T>) => { if (o.disabled) return; onChange(o.value); close(); };

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: PointerEvent) => {
      if (list.current?.contains(e.target as Node) || btn.current?.contains(e.target as Node)) return;
      close(false);
    };
    const onMove = () => !phone && place();
    window.addEventListener('pointerdown', onDoc);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: 'center' }));
    return () => { window.removeEventListener('pointerdown', onDoc); window.removeEventListener('resize', onMove); window.removeEventListener('scroll', onMove, true); };
  }, [open, phone, place]);

  const onKey = (e: React.KeyboardEvent) => {
    if (!open) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) { e.preventDefault(); openIt(); }
      return;
    }
    const at = enabled.indexOf(active);
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    else if (e.key === 'ArrowDown') { e.preventDefault(); setActive(enabled[Math.min(enabled.length - 1, at + 1)] ?? active); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(enabled[Math.max(0, at - 1)] ?? active); }
    else if (e.key === 'Home') { e.preventDefault(); setActive(enabled[0]); }
    else if (e.key === 'End') { e.preventDefault(); setActive(enabled[enabled.length - 1]); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); const o = options[active]; if (o) pick(o); }
    else if (e.key === 'Tab') close(false);
    else if (e.key.length === 1) {
      const now = Date.now();
      typed.current = { s: (now - typed.current.t < 700 ? typed.current.s : '') + e.key.toLowerCase(), t: now };
      const hit = options.findIndex((o) => !o.disabled && o.label.toLowerCase().startsWith(typed.current.s));
      if (hit >= 0) setActive(hit);
    }
  };
  useEffect(() => { if (open) list.current?.querySelector<HTMLElement>(`[data-i="${active}"]`)?.scrollIntoView({ block: 'nearest' }); }, [active, open]);

  const rows = (
    <div role="listbox" id={listId} aria-label={label ?? title} className="py-1">
      {options.map((o, i) => {
        const header = o.group && o.group !== options[i - 1]?.group;
        const sel = o.value === value;
        return (
          <div key={`${String(o.value)}-${i}`}>
            {header && <div className="px-4 pb-1.5 pt-3 text-[11px] font-semibold uppercase tracking-[0.12em] text-ink-500 first:pt-1.5">{o.group}</div>}
            <div role="option" data-i={i} aria-selected={sel} aria-disabled={o.disabled}
              onPointerEnter={() => !phone && setActive(i)} onClick={() => pick(o)}
              className={`mx-1.5 flex items-center gap-3 rounded-xl px-3 transition-colors duration-150 ${phone ? 'min-h-[50px] text-[15px]' : 'min-h-[38px] text-sm'} ${o.disabled ? 'opacity-40' : 'cursor-pointer'} ${active === i && !phone ? 'bg-white/[0.07]' : ''} ${sel ? 'text-gold-300' : 'text-ink-100'} active:bg-white/[0.09]`}>
              <span className="min-w-0 flex-1 py-2 leading-snug">{o.label}{o.hint && <span className="mt-0.5 block text-xs text-ink-400">{o.hint}</span>}</span>
              <Check size={16} className={`shrink-0 transition-opacity ${sel ? 'opacity-100' : 'opacity-0'}`} />
            </div>
          </div>
        );
      })}
    </div>
  );

  return (
    <>
      <button ref={btn} type="button" disabled={disabled} aria-haspopup="listbox" aria-expanded={open} aria-controls={open ? listId : undefined} aria-label={label}
        onClick={() => (open ? close() : openIt())} onKeyDown={onKey}
        className={`input flex items-center justify-between gap-2 text-left ${size === 'sm' ? '!min-h-[36px] !py-1 text-xs' : ''} ${open ? '!border-gold-400/70 ring-4 ring-gold-400/10' : ''} disabled:opacity-50 ${className}`}>
        <span className={`line-clamp-2 min-w-0 flex-1 break-words leading-snug ${current ? 'text-ink-100' : 'text-ink-400'}`} title={current?.label}>{current?.label ?? placeholder}</span>
        <ChevronDown size={16} className={`shrink-0 text-ink-400 transition-transform duration-200 ${open ? 'rotate-180' : ''}`} />
      </button>
      {open && createPortal(
        phone ? (
          <div ref={sheetRef} data-sheet-overlay className="animate-fade fixed inset-0 z-[80] flex items-end bg-black/55 backdrop-blur-[3px]" onKeyDown={onKey}>
            <div ref={list} data-sheet-panel className="animate-sheet flex max-h-[72dvh] w-full flex-col rounded-t-[28px] border-t border-white/10 bg-ink-850 shadow-pop">
              <div className="flex justify-center pb-1 pt-2.5"><span className="h-1.5 w-10 rounded-full bg-ink-500/70" /></div>
              <div className="flex items-center justify-between px-5 pb-2">
                <span className="text-[15px] font-semibold text-ink-100">{title ?? label ?? 'Choose'}</span>
                <button className="btn-icon -mr-2" onClick={() => close()} aria-label="Close"><X size={18} /></button>
              </div>
              <div className="overflow-y-auto overscroll-contain pb-[calc(12px+var(--safe-bottom))]">{rows}</div>
            </div>
          </div>
        ) : pos && (
          <div ref={(el) => { list.current = el; (sheetRef as React.MutableRefObject<HTMLDivElement | null>).current = el; }} onKeyDown={onKey} data-popover
            className="animate-pop fixed z-[80] overflow-y-auto overscroll-contain rounded-2xl border border-white/10 bg-ink-800/95 shadow-pop backdrop-blur-xl"
            style={{ left: pos.left, width: pos.width, maxHeight: pos.maxH, ...(pos.up ? { bottom: window.innerHeight - pos.top } : { top: pos.top }) }}>
            {rows}
          </div>
        ),
        document.body,
      )}
    </>
  );
}

/** Button with a built-in loading state (spinner, disabled, label kept so width doesn't jump). */
export function Button({ loading, variant = 'default', children, className = '', disabled, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { loading?: boolean; variant?: 'default' | 'gold' | 'danger' | 'ghost' }) {
  const cls = variant === 'gold' ? 'btn-gold' : variant === 'danger' ? 'btn-danger' : variant === 'ghost' ? 'btn-ghost' : 'btn';
  return (
    <button {...rest} disabled={disabled || loading} aria-busy={loading || undefined} className={`${cls} ${className}`}>
      {loading && <span className="spinner" />}
      {children}
    </button>
  );
}

export function Skeleton({ className = '' }: { className?: string }) {
  return <div className={`skeleton ${className}`} />;
}

/** Page-level loading placeholder used while a lazy page's code downloads. */
export function PageSkeleton() {
  return (
    <div className="mx-auto max-w-6xl space-y-4" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-8 w-48" />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24 rounded-2xl" />)}</div>
      <Skeleton className="h-64 rounded-2xl" />
      <div className="grid gap-3 md:grid-cols-2"><Skeleton className="h-40 rounded-2xl" /><Skeleton className="h-40 rounded-2xl" /></div>
    </div>
  );
}

/* ------------------------------------------------------------------ date / time / choices ------------------------ */

const pad2 = (n: number) => String(n).padStart(2, '0');

/**
 * Date and time fields: a clean, fixed-width display ("28 Nov 2026", "04:49") with the native picker invisibly on top,
 * so iPhone shows its own wheel/calendar but never its long, overflowing labels ("4:49 in the morning").
 */
export function DateField({ value, onChange, label, min, max, className = '' }: { value: string; onChange: (v: string) => void; label?: string; min?: string; max?: string; className?: string }) {
  const shown = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T12:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric', timeZone: 'UTC' })
    : 'Pick a date';
  return (
    <div className={`input relative flex items-center gap-2.5 focus-within:!border-gold-400/70 focus-within:ring-4 focus-within:ring-gold-400/10 ${className}`}>
      <CalendarDays size={16} className="shrink-0 text-ink-400" />
      <span className={`min-w-0 flex-1 truncate ${value ? 'text-ink-100' : 'text-ink-400'}`}>{shown}</span>
      <input type="date" aria-label={label ?? 'Date'} value={value} min={min} max={max} onChange={(e) => onChange(e.target.value)}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0 [color-scheme:dark]" />
    </div>
  );
}

export function TimeField({ value, onChange, label, placeholder = '--:--', className = '' }: { value: string; onChange: (v: string) => void; label?: string; placeholder?: string; className?: string }) {
  const ok = /^\d{2}:\d{2}/.test(value);
  const shown = ok ? `${pad2(Number(value.slice(0, 2)))}:${value.slice(3, 5)}` : placeholder;
  return (
    <div className={`input relative flex items-center gap-2.5 focus-within:!border-gold-400/70 focus-within:ring-4 focus-within:ring-gold-400/10 ${className}`}>
      <Clock3 size={16} className="shrink-0 text-ink-400" />
      <span className={`num min-w-0 flex-1 ${ok ? 'text-ink-100' : 'text-ink-400'}`}>{shown}</span>
      {ok && <span className="text-[11px] text-ink-500">24h</span>}
      <input type="time" aria-label={label ?? 'Time'} value={value} onChange={(e) => onChange(e.target.value)}
        className="absolute inset-0 h-full w-full cursor-pointer opacity-0 [color-scheme:dark]" />
    </div>
  );
}

/** Tappable choice tiles (single choice) — like a segmented control that wraps onto several rows. */
export function ChoiceChips<T extends string>({ value, options, onChange, cols = 3 }: { value: T | null | undefined; options: { value: T; label: string; icon?: ReactNode }[]; onChange: (v: T) => void; cols?: 2 | 3 | 4 }) {
  const grid = cols === 2 ? 'grid-cols-2' : cols === 4 ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-2 sm:grid-cols-3';
  return (
    <div role="radiogroup" className={`grid gap-2 ${grid}`}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <button key={o.value} type="button" role="radio" aria-checked={on} onClick={() => onChange(o.value)}
            className={`flex min-h-[46px] items-center justify-center gap-2 rounded-2xl border px-3 text-[13px] font-semibold transition-[transform,background-color,border-color,color,box-shadow] duration-300 ease-[cubic-bezier(.175,.885,.32,1.275)] active:scale-[0.94] ${on ? 'border-gold-400/50 bg-[linear-gradient(160deg,rgb(var(--gold-400)/0.20),rgb(var(--gold-400)/0.06))] text-gold-200 shadow-[0_8px_20px_-12px_rgb(var(--gold-400)/0.7)]' : 'border-white/[0.07] bg-ink-900/70 text-ink-300 hover:border-white/15 hover:text-ink-100'}`}>
            {o.icon}<span className="min-w-0 break-words leading-tight">{o.label}</span>
          </button>
        );
      })}
    </div>
  );
}
