import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { signOut } from 'firebase/auth';
import {
  BarChart3, Bell, BellRing, BookOpenText, Bot, CalendarDays, CandlestickChart, ChevronsLeft, ChevronsRight, Code2, FlaskConical,
  Gauge, Landmark, Library, LogOut, Menu, MessageSquareText, Radar, Settings, WifiOff, X, type LucideIcon,
} from 'lucide-react';
import { feed } from './market/feed';
import { startScriptRegistry } from './indicators/registry';
import { startAlertEngine, useAlerts } from './alerts/engine';
import { useAuth } from './lib/db';
import { auth, firebaseEnabled } from './lib/firebase';
import { useSettings } from './store/settings';
import { startSettingsSync } from './store/settingsSync';
import { useThemeEffect } from './store/theme';
import { FeedBadge } from './components/FeedStatus';
import { AurexLogo, AurexMark, Splash } from './components/Brand';
import { ErrorBoundary } from './components/ErrorBoundary';
import { PageSkeleton, useExitGhost } from './components/ui';
import { DialogHost } from './components/dialogs';
import { MarketPill } from './components/MarketPill';
import LoginPage from './pages/LoginPage';

// Every page is lazy-loaded so the first paint only ships the shell.
const ChartPage = lazy(() => import('./pages/ChartPage'));
const BacktestPage = lazy(() => import('./pages/BacktestPage'));
const JourneyPage = lazy(() => import('./pages/JourneyPage'));
const CashflowPage = lazy(() => import('./pages/CashflowPage'));
const CalendarPage = lazy(() => import('./pages/CalendarPage'));
const AnalyticsPage = lazy(() => import('./pages/AnalyticsPage'));
const StrategiesPage = lazy(() => import('./pages/StrategiesPage'));
const IndicatorsPage = lazy(() => import('./pages/IndicatorsPage'));
const AlertsPage = lazy(() => import('./pages/AlertsPage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));
const DashboardPage = lazy(() => import('./pages/DashboardPage'));
const AiAnalystPage = lazy(() => import('./pages/AiAnalystPage'));
const AssistantPage = lazy(() => import('./pages/AssistantPage'));
const SignalsPage = lazy(() => import('./pages/SignalsPage'));
const SignalDetailPage = lazy(() => import('./pages/SignalDetailPage'));
const NotificationsPage = lazy(() => import('./pages/NotificationsPage'));

interface NavItem { to: string; label: string; short?: string; icon: LucideIcon; group?: string[] }
const SECTIONS: { title: string; items: NavItem[] }[] = [
  { title: 'Overview', items: [
    { to: '/', label: 'Dashboard', short: 'Home', icon: Gauge },
    { to: '/chart', label: 'Chart', icon: CandlestickChart },
  ] },
  { title: 'Intelligence', items: [
    { to: '/ai', label: 'AI Gold Analyst', short: 'AI', icon: Bot, group: ['/ai', '/assistant', '/signals'] },
    { to: '/assistant', label: 'AUREX Assistant', short: 'Assistant', icon: MessageSquareText },
    { to: '/signals', label: 'Signals', icon: Radar },
  ] },
  { title: 'Research', items: [
    { to: '/strategies', label: 'Strategy Library', short: 'Strategies', icon: Library },
    { to: '/backtest', label: 'Strategy Tester', short: 'Backtest', icon: FlaskConical },
    { to: '/indicators', label: 'Indicators & Scripts', short: 'Scripts', icon: Code2 },
  ] },
  { title: 'Journal', items: [
    { to: '/journey', label: 'My Trading Journey', short: 'Journal', icon: BookOpenText, group: ['/journey', '/calendar', '/analytics', '/cashflow'] },
    { to: '/calendar', label: 'P&L Calendar', short: 'Calendar', icon: CalendarDays },
    { to: '/analytics', label: 'Performance', short: 'Analytics', icon: BarChart3 },
    { to: '/cashflow', label: 'Deposits & Withdrawals', short: 'Funds', icon: Landmark },
  ] },
  { title: 'System', items: [
    { to: '/alerts', label: 'Price Alerts', short: 'Alerts', icon: BellRing },
    { to: '/notifications', label: 'Notifications', short: 'Notify', icon: Bell },
    { to: '/settings', label: 'Settings', icon: Settings },
  ] },
];
const NAV = SECTIONS.flatMap((s) => s.items);
const MOBILE_TABS = ['/', '/chart', '/ai', '/journey'].map((p) => NAV.find((n) => n.to === p)!);

const matches = (path: string, n: NavItem) => (n.to === '/' ? path === '/' : (n.group ?? [n.to]).some((g) => path === g || path.startsWith(`${g}/`)));

function useOnline() {
  const [on, setOn] = useState(navigator.onLine);
  useEffect(() => {
    const a = () => setOn(true), b = () => setOn(false);
    window.addEventListener('online', a);
    window.addEventListener('offline', b);
    return () => { window.removeEventListener('online', a); window.removeEventListener('offline', b); };
  }, []);
  return on;
}

function Avatar({ size = 32 }: { size?: number }) {
  const user = useAuth((s) => s.user);
  const label = (user?.displayName || user?.email || 'Trader').trim()[0]?.toUpperCase();
  if (user?.photoURL) return <img src={user.photoURL} alt="" referrerPolicy="no-referrer" className="rounded-full object-cover ring-1 ring-white/10" style={{ width: size, height: size }} />;
  return <span className="flex items-center justify-center rounded-full bg-gold-400 font-semibold text-obsidian" style={{ width: size, height: size, fontSize: size * 0.42 }}>{label}</span>;
}

function AccountMenu({ align = 'up', onClose }: { align?: 'up' | 'down'; onClose: () => void }) {
  const user = useAuth((s) => s.user);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const h = (e: PointerEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) onClose(); };
    const t = setTimeout(() => window.addEventListener('pointerdown', h), 0);
    return () => { clearTimeout(t); window.removeEventListener('pointerdown', h); };
  }, [onClose]);
  return (
    <div ref={ref} className={`animate-in absolute z-50 w-64 rounded-2xl border border-white/10 bg-ink-800/95 p-1.5 shadow-pop backdrop-blur-xl ${align === 'up' ? 'bottom-full left-0 mb-2' : 'right-0 top-full mt-2'}`}>
      <div className="flex items-center gap-3 px-3 py-2.5">
        <Avatar size={36} />
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-ink-100">{user?.displayName || 'Trader'}</div>
          <div className="truncate text-xs text-ink-400">{user?.email ?? 'Local mode — this device only'}</div>
        </div>
      </div>
      <div className="my-1 h-px bg-white/5" />
      <NavLink to="/settings" onClick={onClose} className="flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm text-ink-200 transition-colors hover:bg-white/5"><Settings size={16} /> Settings</NavLink>
      {user && <button onClick={() => { onClose(); signOut(auth!); }} className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-sm text-down transition-colors hover:bg-down/10"><LogOut size={16} /> Sign out</button>}
    </div>
  );
}

function Toasts() {
  const { toasts, dismiss } = useAlerts();
  return (
    <div className="pointer-events-none fixed right-3 top-[calc(var(--safe-top)+12px)] z-[60] flex w-80 max-w-[calc(100vw-24px)] flex-col gap-2">
      {toasts.map((t) => (
        <div key={t.id} className="animate-in pointer-events-auto rounded-2xl border border-gold-500/30 bg-ink-800/95 p-3.5 shadow-pop backdrop-blur-xl">
          <div className="flex items-start justify-between gap-2">
            <div>
              <div className="text-xs font-semibold text-gold-300">{t.title}</div>
              <div className="mt-0.5 text-sm text-ink-200">{t.body}</div>
            </div>
            <button className="btn-icon h-6 w-6" onClick={() => dismiss(t.id)} aria-label="Dismiss"><X size={14} /></button>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function App() {
  const { user, ready } = useAuth();
  const collapsed = useSettings((s) => s.sidebarCollapsed);
  const set = useSettings((s) => s.set);
  const online = useOnline();
  const loc = useLocation();
  const [moreOpen, setMoreOpen] = useState(false);
  const [menu, setMenu] = useState<'side' | 'top' | null>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  useExitGhost(moreRef, moreOpen);
  const needLogin = firebaseEnabled && ready && !user;
  useThemeEffect();

  useEffect(() => {
    if (needLogin || !ready) return;
    feed.start();
    startScriptRegistry();
    startAlertEngine();
    startSettingsSync();
  }, [needLogin, ready]);

  useEffect(() => { setMoreOpen(false); setMenu(null); }, [loc.pathname]);

  if (!ready) return <Splash />;
  if (needLogin) return <LoginPage />;

  const isChart = loc.pathname === '/chart';
  const isChat = loc.pathname === '/assistant';
  const fullBleed = isChart || isChat;
  const current = NAV.find((n) => n.to === loc.pathname) ?? NAV.find((n) => matches(loc.pathname, n));
  const moreActive = !MOBILE_TABS.some((t) => matches(loc.pathname, t));

  return (
    <div className="flex h-full flex-col">
      {/* Mobile top app bar (hidden on the chart, which has its own toolbar) — sits under the status bar / Dynamic Island */}
      <header className="relative z-30 shrink-0 border-b border-white/[0.06] bg-[linear-gradient(180deg,rgb(var(--ink-900)/0.96),rgb(var(--ink-900)/0.82))] pt-safe backdrop-blur-xl md:hidden">
        {!isChart && (
          <div className="relative flex h-12 items-center justify-between gap-3 px-4">
            <div className="flex min-w-0 items-center gap-2.5">
              <AurexMark size={22} />
              <span className="truncate text-[15px] font-semibold text-ink-100">{current?.short ?? current?.label ?? 'AUREX'}</span>
            </div>
            <div className="flex shrink-0 items-center gap-3">
              <MarketPill compact />
              <button onClick={() => setMenu(menu === 'top' ? null : 'top')} aria-label="Account"><Avatar size={30} /></button>
              {menu === 'top' && <AccountMenu align="down" onClose={() => setMenu(null)} />}
            </div>
          </div>
        )}
      </header>

      {!online && (
        <div className="flex shrink-0 items-center justify-center gap-2 bg-down/15 px-3 py-1.5 text-xs text-down md:pt-safe">
          <WifiOff size={13} /> Offline — no prices. Your saved journal is still available and will sync later.
        </div>
      )}

      <div className="flex min-h-0 flex-1">
        {/* Desktop sidebar */}
        <nav className={`hidden shrink-0 flex-col border-r border-white/[0.06] bg-[linear-gradient(180deg,rgb(var(--ink-900)/0.92),rgb(var(--ink-950)/0.92))] backdrop-blur-xl pl-safe pt-safe transition-[width] duration-300 ease-[cubic-bezier(.2,.8,.2,1)] md:flex ${collapsed ? 'w-[68px]' : 'w-60'}`} aria-label="Main">
          <div className={`flex h-16 items-center ${collapsed ? 'justify-center' : 'px-4'}`}>
            {collapsed ? <AurexMark size={28} /> : <AurexLogo size={28} />}
          </div>
          <div className="flex-1 overflow-y-auto px-3 pb-3">
            {SECTIONS.map((sec) => (
              <div key={sec.title} className="mt-4 first:mt-1">
                {!collapsed ? <div className="px-2.5 pb-1.5 text-[10.5px] font-medium uppercase tracking-[0.16em] text-ink-500">{sec.title}</div> : <div className="mx-auto my-2 h-px w-6 bg-white/5" />}
                <div className="space-y-0.5">
                  {sec.items.map((n) => (
                    <NavLink key={n.to} to={n.to} end={n.to === '/'} title={collapsed ? n.label : undefined}
                      className={({ isActive }) => `group relative flex h-9 items-center gap-3 rounded-xl text-[13.5px] transition-all duration-200 active:scale-[0.98] ${collapsed ? 'justify-center' : 'px-3'} ${isActive ? 'bg-[linear-gradient(90deg,rgb(var(--gold-400)/0.16),rgb(var(--gold-400)/0.04))] font-medium text-gold-300' : 'text-ink-300 hover:translate-x-0.5 hover:bg-white/[0.04] hover:text-ink-100'}`}>
                      {({ isActive }) => (<>
                        {isActive && <span className="absolute left-0 top-1.5 h-6 w-[3px] rounded-r-full bg-gold-400" />}
                        <n.icon size={17} className="shrink-0" strokeWidth={isActive ? 2.1 : 1.8} />
                        {!collapsed && <span className="truncate">{n.label}</span>}
                      </>)}
                    </NavLink>
                  ))}
                </div>
              </div>
            ))}
          </div>
          {!collapsed && <div className="mx-3 mb-2 rounded-xl border border-white/5 px-3 py-2"><FeedBadge compact /></div>}
          <div className="relative border-t border-white/5 p-3 pb-[calc(12px+var(--safe-bottom))]">
            {menu === 'side' && <AccountMenu onClose={() => setMenu(null)} />}
            <div className={`flex items-center gap-2 ${collapsed ? 'flex-col' : ''}`}>
              <button onClick={() => setMenu(menu === 'side' ? null : 'side')} className={`flex min-w-0 flex-1 items-center gap-2.5 rounded-xl p-1.5 text-left transition-colors hover:bg-white/[0.04] ${collapsed ? 'justify-center' : ''}`}>
                <Avatar size={30} />
                {!collapsed && <div className="min-w-0"><div className="truncate text-sm font-medium text-ink-100">{user?.displayName || 'Trader'}</div><div className="truncate text-[11px] text-ink-400">{user?.email ?? 'Local mode'}</div></div>}
              </button>
              <button className="btn-icon shrink-0" onClick={() => set({ sidebarCollapsed: !collapsed })} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
                {collapsed ? <ChevronsRight size={16} /> : <ChevronsLeft size={16} />}
              </button>
            </div>
          </div>
        </nav>

        <main className={`min-w-0 flex-1 ${fullBleed ? 'overflow-hidden' : 'overflow-y-auto overscroll-contain'} md:pt-safe`}>
          <ErrorBoundary key={loc.pathname}>
            <Suspense fallback={fullBleed ? <div className="flex h-full items-center justify-center"><Splash label="LOADING" /></div> : <div className="px-4 pt-4 md:px-8 md:pt-7"><PageSkeleton /></div>}>
              <div key={loc.pathname} className={fullBleed ? 'page-in h-full' : 'page-in px-4 pb-10 pt-4 md:px-8 md:pb-12 md:pt-7'}>
                <Routes>
                  <Route path="/" element={<DashboardPage />} />
                  <Route path="/chart" element={<ChartPage />} />
                  <Route path="/ai" element={<AiAnalystPage />} />
                  <Route path="/assistant" element={<AssistantPage />} />
                  <Route path="/signals" element={<SignalsPage />} />
                  <Route path="/signals/:id" element={<SignalDetailPage />} />
                  <Route path="/notifications" element={<NotificationsPage />} />
                  <Route path="/journey" element={<JourneyPage />} />
                  <Route path="/calendar" element={<CalendarPage />} />
                  <Route path="/analytics" element={<AnalyticsPage />} />
                  <Route path="/backtest" element={<BacktestPage />} />
                  <Route path="/cashflow" element={<CashflowPage />} />
                  <Route path="/strategies" element={<StrategiesPage />} />
                  <Route path="/indicators" element={<IndicatorsPage />} />
                  <Route path="/alerts" element={<AlertsPage />} />
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="*" element={<div className="card p-8 text-center text-sm text-ink-400">Page not found. <NavLink to="/" className="text-gold-300">Go to the dashboard</NavLink></div>} />
                </Routes>
              </div>
            </Suspense>
          </ErrorBoundary>
        </main>
      </div>

      {/* Mobile tab bar: Home | Chart | AI | Journal | More — docked to the bottom edge, clears the home indicator */}
      <nav className="relative z-40 shrink-0 border-t border-white/[0.06] bg-[linear-gradient(180deg,rgb(var(--ink-900)/0.82),rgb(var(--ink-950)/0.96))] pb-safe backdrop-blur-xl md:hidden" aria-label="Tabs">
        <div className="relative flex h-[60px] items-stretch">
          <span aria-hidden className="pointer-events-none absolute top-0 h-[2px] rounded-full bg-[linear-gradient(90deg,transparent,#E8CF8F,transparent)] transition-all duration-500 ease-[cubic-bezier(.22,1,.36,1)]" style={{ width: '20%', left: `${(moreOpen || moreActive ? 4 : Math.max(0, MOBILE_TABS.findIndex((t) => matches(loc.pathname, t)))) * 20}%` }} />
          {MOBILE_TABS.map((n) => {
            const active = matches(loc.pathname, n);
            return (
              <NavLink key={n.to} to={n.to} end={n.to === '/'} className={`group flex flex-1 flex-col items-center justify-center gap-1 transition-colors ${active ? 'tab-active text-gold-300' : 'text-ink-400 active:text-ink-200'}`}>
                <span className={`tab-icon flex h-8 w-14 items-center justify-center rounded-full group-active:scale-90 ${active ? 'bg-gold-400/15' : ''}`}><n.icon size={21} strokeWidth={active ? 2.2 : 1.8} /></span>
                <span className="text-[10.5px] font-medium">{n.short ?? n.label}</span>
              </NavLink>
            );
          })}
          <button className={`group flex flex-1 flex-col items-center justify-center gap-1 transition-colors ${moreOpen || moreActive ? 'tab-active text-gold-300' : 'text-ink-400'}`} onClick={() => setMoreOpen(!moreOpen)} aria-expanded={moreOpen}>
            <span className={`tab-icon flex h-8 w-14 items-center justify-center rounded-full group-active:scale-90 ${moreOpen || moreActive ? 'bg-gold-400/15' : ''}`}><Menu size={21} /></span>
            <span className="text-[10.5px] font-medium">More</span>
          </button>
        </div>
      </nav>

      {moreOpen && (
        <div ref={moreRef} data-sheet-overlay className="animate-fade fixed inset-0 z-50 bg-black/55 backdrop-blur-[3px] md:hidden" onClick={() => setMoreOpen(false)}>
          <div data-sheet-panel className="animate-sheet absolute inset-x-0 bottom-0 max-h-[85dvh] overflow-y-auto rounded-t-[28px] border-t border-white/10 bg-ink-850 px-4 pb-[calc(20px+var(--safe-bottom))] pt-3" onClick={(e) => e.stopPropagation()}>
            <div className="mx-auto mb-3 h-1 w-10 rounded-full bg-ink-600" />
            {SECTIONS.map((sec) => {
              const items = sec.items.filter((n) => !MOBILE_TABS.includes(n));
              if (!items.length) return null;
              return (
                <div key={sec.title} className="mb-3">
                  <div className="eyebrow mb-1.5 px-1">{sec.title}</div>
                  <div className="grid grid-cols-3 gap-2">
                    {items.map((n) => (
                      <NavLink key={n.to} to={n.to} className={({ isActive }) => `flex min-h-[78px] flex-col items-center justify-center gap-2 rounded-2xl border px-2 py-3 text-center text-xs font-medium leading-tight transition-all duration-200 active:scale-95 ${isActive ? 'border-gold-400/30 bg-[linear-gradient(160deg,rgb(var(--gold-400)/0.18),rgb(var(--gold-400)/0.04))] text-gold-300' : 'border-white/[0.05] bg-white/[0.03] text-ink-200'}`}>
                        <n.icon size={21} />{n.short ?? n.label}
                      </NavLink>
                    ))}
                  </div>
                </div>
              );
            })}
            {user && (
              <button onClick={() => signOut(auth!)} className="mt-1 flex h-12 w-full items-center justify-center gap-2 rounded-2xl bg-white/[0.03] text-sm font-medium text-down active:scale-[0.98]"><LogOut size={16} /> Sign out</button>
            )}
          </div>
        </div>
      )}
      <Toasts />
      <DialogHost />
    </div>
  );
}
