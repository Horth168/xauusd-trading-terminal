import { useMemo } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Line, LineChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { usd } from '../lib/format';
import { token, useResolvedTheme } from '../store/theme';

/** Theme-aware chart palette (re-read when the resolved theme changes so light/dark both work). */
function usePalette() {
  const theme = useResolvedTheme((s) => s.theme);
  return useMemo(() => ({
    grid: token('ink-800'),
    axisLine: token('ink-700'),
    tick: token('ink-400'),
    tooltipBg: token('ink-850'),
    tooltipBorder: token('ink-700'),
    tooltipLabel: token('ink-200'),
    tooltipText: token('ink-100'),
    cursor: token('contrast', 0.04),
    gold: token('gold-400'),
    goldFill: token('gold-400', 0.35),
    up: token('up'),
    down: token('down'),
    info: token('info'),
    neutral: token('ink-500'),
    theme,
  }), [theme]);
}

type Palette = ReturnType<typeof usePalette>;
const axisOf = (p: Palette) => ({ stroke: p.axisLine, tick: { fill: p.tick, fontSize: 11 }, tickLine: false });
const tooltipOf = (p: Palette) => ({
  contentStyle: { background: p.tooltipBg, border: `1px solid ${p.tooltipBorder}`, borderRadius: 10, fontSize: 12, color: p.tooltipText },
  labelStyle: { color: p.tooltipLabel }, itemStyle: { color: p.tooltipText },
});

export function downsample<T>(arr: T[], max = 1200): T[] {
  if (arr.length <= max) return arr;
  const step = arr.length / max;
  const out: T[] = [];
  for (let i = 0; i < max; i++) out.push(arr[Math.floor(i * step)]);
  out.push(arr[arr.length - 1]);
  return out;
}

export function EquityChart({ data, height = 260, showBalance = true }: { data: { label: string; equity: number; balance?: number }[]; height?: number; showBalance?: boolean }) {
  const p = usePalette();
  const min = Math.min(...data.map((d) => Math.min(d.equity, d.balance ?? d.equity)));
  const max = Math.max(...data.map((d) => Math.max(d.equity, d.balance ?? d.equity)));
  const pad = (max - min) * 0.05 || 1;
  const axis = axisOf(p);
  return (
    <ResponsiveContainer width="100%" height={height}>
      <AreaChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id={`eqFill-${p.theme}`} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={p.gold} stopOpacity={0.35} />
            <stop offset="100%" stopColor={p.gold} stopOpacity={0} />
          </linearGradient>
        </defs>
        <CartesianGrid stroke={p.grid} vertical={false} />
        <XAxis dataKey="label" {...axis} minTickGap={40} />
        <YAxis {...axis} width={70} domain={[min - pad, max + pad]} tickFormatter={(v) => usd(v, 0)} />
        <Tooltip {...tooltipOf(p)} formatter={(v: number) => usd(v)} />
        <Area type="monotone" dataKey="equity" name="Equity" stroke={p.gold} fill={`url(#eqFill-${p.theme})`} strokeWidth={2} dot={false} isAnimationActive={false} />
        {showBalance && <Area type="stepAfter" dataKey="balance" name="Balance" stroke={p.info} fill="none" strokeWidth={1.5} dot={false} isAnimationActive={false} />}
      </AreaChart>
    </ResponsiveContainer>
  );
}

/** Green/red P&L bars. `layout="vertical"` draws horizontal bars (good for category names on phones). */
export function PnlBars({ data, height = 220, layout = 'horizontal', categoryWidth = 90 }: { data: { label: string; pnl: number }[]; height?: number; layout?: 'horizontal' | 'vertical'; categoryWidth?: number }) {
  const p = usePalette();
  const axis = axisOf(p);
  const vertical = layout === 'vertical';
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} layout={layout} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid stroke={p.grid} vertical={vertical} horizontal={!vertical} />
        {vertical ? <>
          <XAxis type="number" {...axis} tickFormatter={(v) => usd(v, 0)} />
          <YAxis type="category" dataKey="label" {...axis} width={categoryWidth} interval={0} />
        </> : <>
          <XAxis dataKey="label" {...axis} minTickGap={20} />
          <YAxis {...axis} width={64} tickFormatter={(v) => usd(v, 0)} />
        </>}
        <Tooltip {...tooltipOf(p)} formatter={(v: number) => usd(v)} cursor={{ fill: p.cursor }} />
        {vertical ? <ReferenceLine x={0} stroke={p.axisLine} /> : <ReferenceLine y={0} stroke={p.axisLine} />}
        <Bar dataKey="pnl" name="Net P&L" isAnimationActive={false} radius={vertical ? [0, 3, 3, 0] : [3, 3, 0, 0]} maxBarSize={36}>
          {data.map((d, i) => <Cell key={i} fill={d.pnl > 0 ? p.up : d.pnl < 0 ? p.down : p.neutral} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

/** Count histogram; bars coloured by the sign of their bucket (`sign`: 1 profit, −1 loss, 0 neutral). */
export function CountBars({ data, height = 220, name = 'Trades' }: { data: { label: string; count: number; sign?: number }[]; height?: number; name?: string }) {
  const p = usePalette();
  const axis = axisOf(p);
  return (
    <ResponsiveContainer width="100%" height={height}>
      <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} barCategoryGap={2}>
        <CartesianGrid stroke={p.grid} vertical={false} />
        <XAxis dataKey="label" {...axis} minTickGap={8} fontSize={10} />
        <YAxis {...axis} width={32} allowDecimals={false} />
        <Tooltip {...tooltipOf(p)} cursor={{ fill: p.cursor }} />
        <Bar dataKey="count" name={name} isAnimationActive={false} radius={[3, 3, 0, 0]}>
          {data.map((d, i) => <Cell key={i} fill={(d.sign ?? 0) > 0 ? p.up : (d.sign ?? 0) < 0 ? p.down : p.neutral} />)}
        </Bar>
      </BarChart>
    </ResponsiveContainer>
  );
}

export function MultiLine({ data, series, height = 260, yFormat = (v: number) => usd(v, 0) }: { data: Record<string, any>[]; series: { key: string; name: string; color: string }[]; height?: number; yFormat?: (v: number) => string }) {
  const p = usePalette();
  const axis = axisOf(p);
  return (
    <ResponsiveContainer width="100%" height={height}>
      <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
        <CartesianGrid stroke={p.grid} vertical={false} />
        <XAxis dataKey="label" {...axis} minTickGap={40} />
        <YAxis {...axis} width={64} tickFormatter={yFormat} />
        <Tooltip {...tooltipOf(p)} formatter={(v: number) => yFormat(v)} />
        <Legend wrapperStyle={{ fontSize: 11 }} />
        {series.map((s) => <Line key={s.key} dataKey={s.key} name={s.name} stroke={s.color} dot={false} strokeWidth={1.8} isAnimationActive={false} connectNulls />)}
      </LineChart>
    </ResponsiveContainer>
  );
}
