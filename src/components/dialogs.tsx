import { useEffect, useRef, useState } from 'react';
import { create } from 'zustand';
import { AlertTriangle, Info } from 'lucide-react';
import { Modal } from './ui';

/**
 * In-app replacements for window.confirm / prompt / alert: same bottom-sheet look as the rest of AUREX,
 * safe-area aware, keyboard friendly. Usage: `if (await dialog.confirm({ title, message, danger: true })) …`.
 */
type Req =
  | { kind: 'confirm'; title: string; message?: string; confirmLabel?: string; danger?: boolean; resolve: (v: boolean) => void }
  | { kind: 'prompt'; title: string; message?: string; label?: string; defaultValue?: string; confirmLabel?: string; resolve: (v: string | null) => void }
  | { kind: 'alert'; title: string; message?: string; resolve: () => void };

const useDialogs = create<{ req: Req | null }>(() => ({ req: null }));

export const dialog = {
  confirm: (o: { title: string; message?: string; confirmLabel?: string; danger?: boolean }) =>
    new Promise<boolean>((resolve) => useDialogs.setState({ req: { kind: 'confirm', ...o, resolve } })),
  prompt: (o: { title: string; message?: string; label?: string; defaultValue?: string; confirmLabel?: string }) =>
    new Promise<string | null>((resolve) => useDialogs.setState({ req: { kind: 'prompt', ...o, resolve } })),
  alert: (o: { title: string; message?: string }) =>
    new Promise<void>((resolve) => useDialogs.setState({ req: { kind: 'alert', ...o, resolve } })),
};

export function DialogHost() {
  const req = useDialogs((s) => s.req);
  const [text, setText] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (req?.kind === 'prompt') { setText(req.defaultValue ?? ''); setTimeout(() => input.current?.select(), 260); }
  }, [req]);
  if (!req) return null;
  const finish = (v: boolean) => {
    useDialogs.setState({ req: null });
    if (req.kind === 'confirm') req.resolve(v);
    else if (req.kind === 'prompt') req.resolve(v ? text.trim() || null : null);
    else req.resolve();
  };
  const danger = req.kind === 'confirm' && req.danger;
  return (
    <Modal open onClose={() => finish(false)} title={req.title}
      footer={<>
        {req.kind !== 'alert' && <button className="btn" onClick={() => finish(false)}>Cancel</button>}
        <button className={danger ? 'btn-danger' : 'btn-gold'} autoFocus={req.kind !== 'prompt'} onClick={() => finish(true)}>
          {req.kind === 'alert' ? 'OK' : (req.confirmLabel ?? (danger ? 'Delete' : 'Confirm'))}
        </button>
      </>}>
      <div className="flex gap-3">
        {req.kind !== 'prompt' && <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${danger ? 'bg-down/15 text-down' : 'bg-gold-400/15 text-gold-300'}`}>{danger ? <AlertTriangle size={18} /> : <Info size={18} />}</span>}
        <div className="min-w-0 flex-1">
          {req.message && <p className="break-words text-sm leading-relaxed text-ink-300">{req.message}</p>}
          {req.kind === 'prompt' && (
            <form className="mt-3" onSubmit={(e) => { e.preventDefault(); finish(true); }}>
              {req.label && <span className="label">{req.label}</span>}
              <input ref={input} className="input" value={text} onChange={(e) => setText(e.target.value)} maxLength={120} />
            </form>
          )}
        </div>
      </div>
    </Modal>
  );
}
