'use client';

import { useState } from 'react';

/** Single-series daily line chart: 2px line, light area, crosshair + tooltip on hover. */
export function DailyLineChart({
  data,
  label,
  extra,
}: {
  data: { date: string; value: number; extra?: number }[];
  label: string;
  extra?: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  if (!data.length) return <p className="py-10 text-center text-sm text-slate-500">No data for this period.</p>;

  const W = 720;
  const H = 200;
  const pad = { l: 36, r: 8, t: 10, b: 22 };
  const max = Math.max(1, ...data.map((d) => d.value));
  const niceMax = Math.ceil(max / 5) * 5 || 5;
  const x = (i: number) => pad.l + (data.length === 1 ? 0 : (i / (data.length - 1)) * (W - pad.l - pad.r));
  const y = (v: number) => pad.t + (1 - v / niceMax) * (H - pad.t - pad.b);
  const line = data.map((d, i) => `${i ? 'L' : 'M'}${x(i)},${y(d.value)}`).join('');
  const area = `${line}L${x(data.length - 1)},${y(0)}L${x(0)},${y(0)}Z`;
  const ticks = [0, niceMax / 2, niceMax];
  const labelEvery = Math.ceil(data.length / 6);
  const h = hover != null ? data[hover] : null;

  return (
    <div className="relative">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        className="h-52 w-full"
        role="img"
        aria-label={`${label} per day`}
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          const px = ((e.clientX - r.left) / r.width) * W;
          const i = Math.round(((px - pad.l) / (W - pad.l - pad.r)) * (data.length - 1));
          setHover(Math.max(0, Math.min(data.length - 1, i)));
        }}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={W - pad.r} y1={y(t)} y2={y(t)} className="stroke-slate-100" />
            <text x={pad.l - 6} y={y(t) + 4} textAnchor="end" className="fill-slate-400 text-[10px]">
              {Math.round(t).toLocaleString()}
            </text>
          </g>
        ))}
        {data.map((d, i) =>
          i % labelEvery === 0 ? (
            <text key={d.date} x={x(i)} y={H - 6} textAnchor="middle" className="fill-slate-400 text-[10px]">
              {new Date(d.date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}
            </text>
          ) : null,
        )}
        <path d={area} className="fill-brand-500/10" />
        <path d={line} fill="none" strokeWidth={2} strokeLinejoin="round" className="stroke-brand-600" />
        {h && hover != null && (
          <>
            <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={y(0)} className="stroke-slate-300" strokeDasharray="3 3" />
            <circle cx={x(hover)} cy={y(h.value)} r={4.5} strokeWidth={2} className="fill-brand-600 stroke-white" />
          </>
        )}
      </svg>
      {h && hover != null && (
        <div
          className="pointer-events-none absolute top-0 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs shadow-md"
          style={{ left: `${(x(hover) / W) * 100}%`, transform: `translateX(${hover > data.length / 2 ? '-105%' : '5%'})` }}
        >
          <p className="font-medium text-slate-900">{new Date(h.date).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}</p>
          <p className="text-slate-600">{label}: <span className="font-medium text-slate-900">{h.value.toLocaleString()}</span></p>
          {extra && h.extra != null && <p className="text-slate-600">{extra}: <span className="font-medium text-slate-900">{h.extra.toLocaleString()}</span></p>}
        </div>
      )}
    </div>
  );
}

/** Ranked horizontal bars: one hue (magnitude), labels in ink, value + share on the right. */
export function BarList({ items, format = (v) => v.toLocaleString() }: { items: { name: string; value: number }[]; format?: (v: number) => string }) {
  if (!items.length) return <p className="py-6 text-center text-sm text-slate-500">No data.</p>;
  const max = Math.max(...items.map((i) => i.value), 1);
  const total = items.reduce((s, i) => s + i.value, 0) || 1;
  return (
    <ul className="space-y-2">
      {items.map((i) => (
        <li key={i.name} className="group" title={`${i.name}: ${format(i.value)} (${((i.value / total) * 100).toFixed(1)}%)`}>
          <div className="mb-0.5 flex justify-between gap-3 text-sm">
            <span className="truncate text-slate-700">{i.name}</span>
            <span className="shrink-0 tabular-nums text-slate-900">
              {format(i.value)} <span className="text-xs text-slate-400">{((i.value / total) * 100).toFixed(0)}%</span>
            </span>
          </div>
          <div className="h-1.5 rounded-full bg-slate-100">
            <div className="h-1.5 rounded-full bg-brand-500 group-hover:bg-brand-700" style={{ width: `${Math.max(2, (i.value / max) * 100)}%` }} />
          </div>
        </li>
      ))}
    </ul>
  );
}
