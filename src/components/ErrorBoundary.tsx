import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';

/** Contains a crash to one page instead of blanking the whole app; shows the real error message. */
export class ErrorBoundary extends Component<{ children: ReactNode; label?: string }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('AUREX page error', error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    const chunk = /Failed to fetch dynamically imported module|Loading chunk/i.test(this.state.error.message);
    return (
      <div className="mx-auto mt-10 max-w-lg px-4">
        <div className="card p-6">
          <div className="flex items-center gap-2 text-down"><AlertTriangle size={18} /><h2 className="font-semibold">{this.props.label ?? 'This page hit an error'}</h2></div>
          <p className="mt-2 text-sm text-ink-300">
            {chunk ? 'A newer version of AUREX was deployed. Reload to get it.' : 'Your data is safe — nothing was changed. You can retry or go back to the dashboard.'}
          </p>
          <pre className="mt-3 max-h-40 overflow-auto rounded-lg bg-ink-900 p-3 text-[11px] text-ink-400">{this.state.error.message}</pre>
          <div className="mt-4 flex gap-2">
            <button className="btn-gold" onClick={() => (chunk ? window.location.reload() : this.setState({ error: null }))}><RotateCcw size={14} /> {chunk ? 'Reload' : 'Retry'}</button>
            <a className="btn" href="/">Dashboard</a>
          </div>
        </div>
      </div>
    );
  }
}
