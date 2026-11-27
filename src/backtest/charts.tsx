/** Theme-aware Recharts used by the Strategy Tester (colours read from CSS tokens so light & dark both work). */
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { token, useResolvedTheme } from '../store/theme';
import { usd } from '../lib/format';

export function useChartTheme() {
  const theme = useResolvedTheme((s) => s.theme); // re-render on theme change
  return {
    theme,
    grid: token('ink-700', 0.6), axis: token('ink-600'), tick: token('ink-400'), text: token('ink-200'),
    bg: token('ink-850'), border: token('ink-700'), gold: token('gold-400'), info: token('info'), up: token('up'), down: token('down'),
    palette: [token('gold-400'), token('info'), token('up'), token('down'), token('gold-200'), token('ink-300')],
  };
}

const axisProps = (c: ReturnType<typeof useChartTheme>) => ({ stroke: c.axis, tick: { fill: c.tick, fontSize: 11 }, tickLine: false });
const tooltipProps = (c: ReturnType<typeof useChartTheme>) => ({
  contentStyle: { background: c.bg, border: `1px solid ${c.border}`, borderRadius: 12, fontSize: 12, color: c.text, boxShadow: '0 12px 32px -12px rgb(0 0 0 / 0.5)', whiteSpace: 'normal' as const },
  labelStyle: { color: c.text },
  wrapperStyle: { maxWidth: 'calc(100vw - 48px)', zIndex: 10, outline: 'none' },
});

/** Single-series curve (equity OR balance) so each can be read on its own scale. */
export function CurveChart({ data, kind, height = 220 }: { data: { label: string; value: number }[]; kind: 'equity' | 'balance'; height?: number }) {
  const c = useChartTheme();
  const vals = data.map((d) => d.value);
  const min = Math.min(...vals), max = Math.max(...vals);
  const pad = (max - min) * 0.05 || 1;
  const color = kind === 'equity' ? c.gold : c.info;
  const gid = `bt-${kind}-${c.theme}`;
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity={0.3} />
            <stop offset="100%" stopColor={color} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke={c.grid} vertical={false} />
        <XAxis dataKey="label" {...axisProps(c)} minTickGap={40} />
        <YAxis {...axisProps(c)} width={70} domain={[min - pad, max + pad]} tickFormatter={(v) => usd(v, 0)} />
        <Tooltip {...tooltipProps(c)} formatter={(v: number) => usd(v)} />
        <Area type={kind === 'balance' ? 'stepAfter' : 'monotone'} dataKey="value" name={kind === 'equity' ? 'Equity' : 'Balance'} stroke={color} fill={`url(#${gid})`} strokeWidth={kind === 'equity' ? 2 : 1.6} dot={false} isAnimationActive={false} />
      </AreaChart>
    </ResponsiveContainer>
  );
}

export function MonthlyBars({ data, height = 220 }: { data: { label: string; pnl: number }[]; height?: number }) {
  const c = useChartTheme();
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid stroke={c.grid} vertical={false} />
        <XAxis dataKey="label" {...axisProps(c)} minTickGap={20} />
        <YAxis {...axisProps(c)} width={64} tickFormatter={(v) => usd(v, 0)} />
        <Tooltip {...tooltipProps(c)} formatter={(v: number) => usd(v)} cursor={{ fill: token('ink-700', 0.3) }} />
        <ReferenceLine y={0} stroke={c.axis} />
        <Bar dataKey="pnl" name="P&L" isAnimationActive={false} radius={[3, 3, 0, 0]}>
          {data.map((d, i) => <Cell key={i} fill={d.pnl >= 0 ? c.up : c.down} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export function MultiCurve({ data, series, height = 260, yFormat = (v: number) => `${v.toFixed(0)}%` }: { data: Record<string, any>[]; series: { key: string; name: string }[]; height?: number; yFormat?: (v: number) => string }) {
  const c = useChartTheme();
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid stroke={c.grid} vertical={false} />
        <XAxis dataKey="label" {...axisProps(c)} minTickGap={40} />
        <YAxis {...axisProps(c)} width={56} tickFormatter={yFormat} />
        <Tooltip {...tooltipProps(c)} formatter={(v: number) => yFormat(v)} />
        <Legend wrapperStyle={{ fontSize: 11, color: c.text, lineHeight: '16px', paddingTop: 4 }} />
        <ReferenceLine y={0} stroke={c.axis} />
        {series.map((s, i) => <Line key={s.key} dataKey={s.key} name={s.name} stroke={c.palette[i % c.palette.length]} dot={false} strokeWidth={1.6} strokeDasharray={i >= c.palette.length ? '5 3' : undefined} isAnimationActive={false} connectNulls />)}
      </LineChart>
    </ResponsiveContainer>
  );
}
