import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { AlertTriangle, Bot, Eraser, Loader2, Menu, MessageSquarePlus, Send, Settings2, Sparkles, Trash2, User, X } from 'lucide-react';
import { useLiveAnalysis } from '../ai/ui/useLiveAnalysis';
import { Markdown } from '../ai/ui/Markdown';
import { answerAssistant, ASSISTANT_QUESTIONS } from '../ai/answers';
import { buildBacktestPack, buildContextPack, buildJournalPack, buildStrategyPack } from '../ai/ui/assistantContext';
import { idToken, newId, removeDoc, saveDoc, useAuth, useCollection, type BaseDoc } from '../lib/db';
import { fmtDateTime } from '../lib/time';
import { useSettings } from '../store/settings';
import { providerLabel } from '../market/providers/labels';
import type { AccountBalance, CashFlow, JournalTrade } from '../journal/stats';

interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  at: number; // ms
  /** who produced the answer: model id, or 'AUREX rule engine' */
  via?: string;
  /** numbers in a model answer that were not found in the app data */
  flagged?: number[];
  /** a notice (setup help / error) shown with the answer, never sent back to the model */
  notice?: { tone: 'warn' | 'error'; text: string; setup?: boolean };
}

interface Conversation extends BaseDoc { title: string; messages: ChatMessage[] }

const MAX_STORED = 80;
const MODE_KEY = 'aurex-assistant-mode';

/** iOS/Android on-screen keyboard height from the VisualViewport API (0 when closed or unsupported). */
function useKeyboardInset() {
  const [inset, setInset] = useState(0);
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const on = () => setInset(Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop)));
    vv.addEventListener('resize', on);
    vv.addEventListener('scroll', on);
    on();
    return () => { vv.removeEventListener('resize', on); vv.removeEventListener('scroll', on); };
  }, []);
  return inset > 80 ? inset : 0; // ignore toolbar jitter
}

export default function AssistantPage() {
  const tz = useSettings((s) => s.timezone);
  const signedIn = useAuth((s) => !!s.user);
  const a = useLiveAnalysis();
  const trades = useCollection<JournalTrade>('trades');
  const cash = useCollection<CashFlow | AccountBalance>('cashflows');
  const strategies = useCollection<BaseDoc & Record<string, unknown>>('strategies');
  const backtests = useCollection<BaseDoc & Record<string, unknown>>('backtests');
  const convs = useCollection<Conversation>('ai_conversations');
  const [activeId, setActiveId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  // Deep link from the dashboard (?q=…) pre-fills the question; the user still presses Send.
  const [params, setParams] = useSearchParams();
  useEffect(() => {
    const q = params.get('q');
    if (q) { setDraft(q.slice(0, 600)); setParams({}, { replace: true }); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [sending, setSending] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const [mode, setMode] = useState<'model' | 'rules'>(() => (localStorage.getItem(MODE_KEY) === 'rules' ? 'rules' : 'model'));
  const [pending, setPending] = useState<ChatMessage[] | null>(null); // optimistic copy while saving
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const kb = useKeyboardInset();

  const sorted = useMemo(() => [...convs.items].sort((x, y) => (y.updatedAt ?? 0) - (x.updatedAt ?? 0)), [convs.items]);
  const active = sorted.find((c) => c.id === activeId) ?? null;
  const messages = pending ?? active?.messages ?? [];

  useEffect(() => { localStorage.setItem(MODE_KEY, mode); }, [mode]);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [messages.length, sending, kb]);
  useEffect(() => { // auto-grow the composer
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [draft]);

  const extras = useMemo(() => ({
    journal: buildJournalPack(trades.items, cash.items, tz),
    strategies: buildStrategyPack(strategies.items),
    backtests: buildBacktestPack(backtests.items),
  }), [trades.items, cash.items, strategies.items, backtests.items, tz]);

  const contextPack = useCallback(() => buildContextPack({
    report: a.report, origin: a.origin, analysisError: a.error, signals: a.signals, journal: extras.journal,
    strategies: extras.strategies, backtests: extras.backtests, timezone: tz,
  }), [a.report, a.origin, a.error, a.signals, extras, tz]);

  const persist = async (id: string, title: string, msgs: ChatMessage[], createdAt?: number) => {
    await saveDoc<Conversation>('ai_conversations', { id, title, messages: msgs.slice(-MAX_STORED), ...(createdAt ? { createdAt } : {}) });
  };

  const send = async (question: string) => {
    const q = question.trim().slice(0, 2000);
    if (!q || sending) return;
    setDraft('');
    setSending(true);
    const id = active?.id ?? newId();
    const title = active?.title ?? q.slice(0, 60);
    const user: ChatMessage = { id: newId(), role: 'user', text: q, at: Date.now() };
    const history = [...(active?.messages ?? []), user];
    setActiveId(id);
    setPending(history);
    persist(id, title, history, active?.createdAt).catch(() => {});

    const local = () => answerAssistant(q, a.report, a.signals, extras, a.error);
    let reply: ChatMessage;
    if (mode === 'rules') {
      reply = { id: newId(), role: 'assistant', text: local(), at: Date.now(), via: 'AUREX rule engine' };
    } else {
      try {
        const token = await idToken();
        if (!token) throw Object.assign(new Error('signin'), { code: 'signin' });
        const ctx = contextPack();
        const res = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
          body: JSON.stringify({ messages: history.filter((m) => !m.notice || m.role === 'user').slice(-12).map((m) => ({ role: m.role, content: m.text })), context: ctx.pack }),
        });
        const j = await res.json().catch(() => ({}));
        if (res.ok && j.answer) reply = { id: newId(), role: 'assistant', text: j.answer, at: Date.now(), via: j.model, flagged: j.flagged };
        else if (j.error === 'not_configured' || res.status === 501) reply = { id: newId(), role: 'assistant', text: local(), at: Date.now(), via: 'AUREX rule engine', notice: { tone: 'warn', setup: true, text: 'The AI model is not set up yet, so this is the rule-based answer.' } };
        else if (res.status === 429) reply = { id: newId(), role: 'assistant', text: local(), at: Date.now(), via: 'AUREX rule engine', notice: { tone: 'warn', text: j.message || 'Rate limit reached: wait a minute. Showing the rule-based answer.' } };
        else if (res.status === 401) reply = { id: newId(), role: 'assistant', text: local(), at: Date.now(), via: 'AUREX rule engine', notice: { tone: 'warn', text: 'Your session expired: sign in again to use the AI model. Showing the rule-based answer.' } };
        else reply = { id: newId(), role: 'assistant', text: local(), at: Date.now(), via: 'AUREX rule engine', notice: { tone: 'error', text: `The AI model could not answer (${j.message || j.error || `HTTP ${res.status}`}). Showing the rule-based answer.` } };
      } catch (e: any) {
        reply = e?.code === 'signin'
          ? { id: newId(), role: 'assistant', text: local(), at: Date.now(), via: 'AUREX rule engine', notice: { tone: 'warn', text: 'Sign in to use the AI model (it needs your account to protect the server key). Showing the rule-based answer.' } }
          : { id: newId(), role: 'assistant', text: local(), at: Date.now(), via: 'AUREX rule engine', notice: { tone: 'error', setup: true, text: `The assistant server is unreachable (${String(e?.message ?? e).slice(0, 80)}). Showing the rule-based answer.` } };
      }
    }
    const next = [...history, reply];
    setPending(next);
    try { await persist(id, title, next, active?.createdAt); } catch { /* shown from pending */ }
    setSending(false);
  };

  // once the saved copy catches up, drop the optimistic one
  useEffect(() => { if (pending && active && active.messages.length >= pending.length) setPending(null); }, [active, pending]);

  const newChat = () => { setActiveId(null); setPending(null); setDrawer(false); setTimeout(() => inputRef.current?.focus(), 50); };
  const clearChat = async () => { if (!active || !window.confirm('Clear all messages in this conversation?')) return; setPending([]); await persist(active.id, active.title, [], active.createdAt); };
  const deleteChat = async (c: Conversation) => {
    if (!window.confirm(`Delete "${c.title}"? This cannot be undone.`)) return;
    await removeDoc('ai_conversations', c.id);
    if (c.id === activeId) newChat();
  };

  const r = a.report;
  const dataLine = r
    ? `${providerLabel(r.market.source)} · ${(r.market.freshness ?? (r.market.fresh ? 'live' : 'stale')).toUpperCase()} · ${fmtDateTime(r.market.updatedAt, tz)}`
    : a.error ? 'No analysis: ' + a.error : 'Loading market data…';

  const list = (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 p-3">
        <button className="btn-gold h-10 flex-1" onClick={newChat}><MessageSquarePlus size={16} /> New conversation</button>
        <button className="btn-icon md:hidden" onClick={() => setDrawer(false)} aria-label="Close"><X size={18} /></button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {convs.loading && <p className="px-2 text-xs text-ink-400">Loading…</p>}
        {!convs.loading && !sorted.length && <p className="px-2 text-xs text-ink-400">No conversations yet.</p>}
        {sorted.map((c) => (
          <div key={c.id} className={`group flex items-center gap-1 rounded-xl px-2 py-1.5 ${c.id === activeId ? 'bg-white/[0.06]' : 'hover:bg-white/[0.03]'}`}>
            <button className="min-w-0 flex-1 text-left" onClick={() => { setActiveId(c.id); setPending(null); setDrawer(false); }}>
              <div className="truncate text-sm text-ink-100">{c.title || 'Untitled'}</div>
              <div className="text-[10.5px] text-ink-500">{c.messages?.length ?? 0} messages · {c.updatedAt ? fmtDateTime(Math.floor(c.updatedAt / 1000), tz) : ''}</div>
            </button>
            <button className="btn-icon opacity-60 hover:text-down group-hover:opacity-100" onClick={() => deleteChat(c)} aria-label="Delete conversation"><Trash2 size={14} /></button>
          </div>
        ))}
      </div>
    </div>
  );

  return (
    <div className="flex h-full min-h-0" style={kb ? { paddingBottom: kb } : undefined}>
      <aside className="hidden w-72 shrink-0 border-r border-white/5 md:block">{list}</aside>
      {drawer && (
        <div className="fixed inset-0 z-40 flex md:hidden" onClick={(e) => e.target === e.currentTarget && setDrawer(false)}>
          <div className="animate-fade absolute inset-0 bg-black/50" onClick={() => setDrawer(false)} />
          <div className="relative h-full w-[82%] max-w-xs border-r border-white/10 bg-ink-900 pt-[var(--safe-top,0px)]">{list}</div>
        </div>
      )}

      <section className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-2 border-b border-white/5 px-3 py-2.5 md:px-5">
          <button className="btn-icon md:hidden" onClick={() => setDrawer(true)} aria-label="Conversations"><Menu size={18} /></button>
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-gold-500/15 text-gold-300"><Sparkles size={16} /></span>
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-semibold text-ink-100">{active?.title ?? 'AUREX AI Assistant'}</div>
            <div className={`truncate text-[11px] ${r && !r.market.fresh ? 'text-gold-300' : 'text-ink-400'}`}>{dataLine}</div>
          </div>
          <div className="flex shrink-0 rounded-lg border border-white/5 bg-ink-900 p-0.5 text-[11px]">
            {(['model', 'rules'] as const).map((m) => <button key={m} onClick={() => setMode(m)} className={`rounded-md px-2 py-1 ${mode === m ? 'bg-ink-700 text-gold-300' : 'text-ink-400'}`}>{m === 'model' ? 'AI model' : 'Rule-based'}</button>)}
          </div>
          {active && <button className="btn-icon" onClick={clearChat} title="Clear conversation" aria-label="Clear conversation"><Eraser size={16} /></button>}
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 py-4 md:px-6">
          <div className="mx-auto max-w-3xl space-y-4">
            {!messages.length && (
              <div className="pt-4 text-center md:pt-10">
                <span className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gold-500/15 text-gold-300"><Bot size={24} /></span>
                <h1 className="mt-3 text-lg font-semibold text-ink-100">AUREX AI Assistant</h1>
                <p className="mx-auto mt-1 max-w-md text-sm text-ink-400">Ask about XAUUSD, your signals, journal, strategies and backtests. Answers use your real app data and the deterministic AUREX engine. It never places trades.</p>
                <div className="mt-5 flex flex-wrap justify-center gap-2">
                  {ASSISTANT_QUESTIONS.map((p) => <button key={p} disabled={sending} onClick={() => send(p)} className="rounded-full border border-white/10 bg-white/[0.03] px-3 py-1.5 text-xs text-ink-200 transition-colors hover:border-gold-500/40 hover:text-gold-300 disabled:opacity-40">{p}</button>)}
                </div>
              </div>
            )}
            {messages.map((m) => (
              <div key={m.id} className={`flex gap-2.5 ${m.role === 'user' ? 'justify-end' : ''}`}>
                {m.role === 'assistant' && <span className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-gold-500/15 text-gold-300"><Bot size={15} /></span>}
                <div className={`min-w-0 rounded-2xl px-3.5 py-2.5 ${m.role === 'user' ? 'max-w-[85%] whitespace-pre-wrap bg-gold-500 text-sm text-obsidian' : 'max-w-[92%] flex-1 bg-white/[0.04] md:max-w-[85%]'}`}>
                  {m.role === 'user' ? m.text : <Markdown text={m.text} />}
                  {m.notice && (
                    <div className={`mt-3 rounded-xl border px-3 py-2 text-xs ${m.notice.tone === 'error' ? 'border-down/30 bg-down/10 text-down' : 'border-gold-500/30 bg-gold-500/10 text-gold-200'}`}>
                      <div className="flex items-start gap-1.5"><AlertTriangle size={13} className="mt-0.5 shrink-0" />{m.notice.text}</div>
                      {m.notice.setup && (
                        <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-ink-300">
                          <li>Create an API key in the Anthropic Console.</li>
                          <li>In Vercel → your project → Settings → Environment Variables, add <code className="text-gold-200">ANTHROPIC_API_KEY</code> (optional: <code className="text-gold-200">AI_MODEL</code>, default claude-sonnet-5-5).</li>
                          <li>Redeploy. The key stays on the server and is never sent to the browser.</li>
                        </ol>
                      )}
                    </div>
                  )}
                  {!!m.flagged?.length && <div className="mt-2 flex items-start gap-1.5 rounded-xl bg-gold-500/10 px-3 py-2 text-[11px] text-gold-200"><AlertTriangle size={13} className="mt-0.5 shrink-0" />These numbers were not found in your app data: {m.flagged.join(', ')}. Treat them with caution.</div>}
                  {m.role === 'assistant' && <div className="mt-2 text-[10.5px] text-ink-500">{m.via === 'AUREX rule engine' ? 'AUREX rule engine (deterministic)' : `AI explanation via ${m.via ?? 'model'}; engine values come from AUREX`} · {fmtDateTime(Math.floor(m.at / 1000), tz)}</div>}
                </div>
                {m.role === 'user' && <span className="mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-white/[0.06] text-ink-300"><User size={15} /></span>}
              </div>
            ))}
            {sending && <div className="flex items-center gap-2 pl-10 text-sm text-ink-400"><Loader2 size={15} className="animate-spin" /> {mode === 'model' ? 'Thinking with your data…' : 'Checking the rules…'}</div>}
            <div ref={endRef} />
          </div>
        </div>

        <div className={`border-t border-white/5 bg-ink-950/80 px-3 pt-2 backdrop-blur md:px-6 ${kb ? 'pb-2' : 'pb-[calc(8px+var(--safe-bottom,0px))]'}`}>
          {!!messages.length && (
            <div className="mx-auto mb-2 flex max-w-3xl gap-1.5 overflow-x-auto [scrollbar-width:none]">
              {ASSISTANT_QUESTIONS.slice(0, 8).map((p) => <button key={p} disabled={sending} onClick={() => send(p)} className="shrink-0 rounded-full border border-white/10 px-2.5 py-1 text-[11px] text-ink-300 hover:text-gold-300 disabled:opacity-40">{p}</button>)}
            </div>
          )}
          <form className="mx-auto flex max-w-3xl items-end gap-2" onSubmit={(e) => { e.preventDefault(); send(draft); }}>
            <textarea
              ref={inputRef}
              rows={1}
              className="input min-h-[44px] flex-1 resize-none py-2.5 text-[16px] md:text-sm"
              placeholder="Ask AUREX about XAUUSD, your signals or your trading…"
              value={draft}
              maxLength={2000}
              onChange={(e) => setDraft(e.target.value)}
              onFocus={() => setTimeout(() => endRef.current?.scrollIntoView({ block: 'end' }), 250)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); send(draft); } }}
            />
            <button className="btn-gold h-11 w-11 shrink-0 px-0" disabled={!draft.trim() || sending} aria-label="Send">{sending ? <Loader2 size={16} className="animate-spin" /> : <Send size={16} />}</button>
          </form>
          <p className="mx-auto mt-1.5 flex max-w-3xl items-center justify-between gap-2 text-[10.5px] text-ink-500">
            <span>Analysis only, not financial advice. Confidence scores are rule-based, not win probabilities.{!signedIn ? ' Sign in to use the AI model.' : ''}</span>
            <Link to="/ai" className="flex shrink-0 items-center gap-1 hover:text-ink-300"><Settings2 size={11} /> AI Analyst</Link>
          </p>
        </div>
      </section>
    </div>
  );
}
