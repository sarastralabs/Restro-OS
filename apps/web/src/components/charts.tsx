"use client";

// Small SVG charts for the dashboard, following one set of rules:
// - emphasis: the period that matters in the accent blue, context in gray; one axis only.
// - thin marks: columns <= 24px with a 4px rounded data-end, square at the baseline; 2px lines.
// - recessive hairline grid; text in text inks, never in the series colour.
// - every chart has a hover tooltip and a data table behind it.
import { useEffect, useRef, useState, type ReactNode } from "react";

export const VIZ = {
  accent: "#257de0",
  context: "#a3a3a3",
  grid: "#e7e7e7",
  axis: "#c2c2c2",
  ink: "#191919",
  ink2: "#666666",
  up: "#006c10",
  down: "#b42318",
  // Sequential blue, light -> dark (magnitude).
  ramp: ["#cce3fd", "#9dc8f7", "#6aabf1", "#338ced", "#2370cd", "#1757ac", "#0e3d7e"],
  empty: "#f3f3f3",
};

/** The space a chart has. 0 until measured: a chart draws nothing before then, so it never pushes its card wider. */
function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, Math.floor(e.contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

interface Tip { x: number; y: number; content: ReactNode }

function TipBox({ tip, width }: { tip: Tip | null; width: number }) {
  if (!tip) return null;
  const left = Math.min(Math.max(tip.x + 12, 0), width - 200);
  return (
    <div className="pointer-events-none absolute z-10 w-max max-w-[220px] rounded-lg bg-white px-3 py-2 text-xs text-stone-800 shadow-lg ring-1 ring-black/10" style={{ left, top: Math.max(0, tip.y - 12) }} role="status">
      {tip.content}
    </div>
  );
}

/** Rounded data-end, square at the baseline. */
function columnPath(x: number, y: number, w: number, h: number) {
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h} V${y + r} Q${x},${y} ${x + r},${y} H${x + w - r} Q${x + w},${y} ${x + w},${y + r} V${y + h} Z`;
}

/** Nice gridline steps for a max value. */
function ticks(max: number, n = 3) {
  if (max <= 0) return [0];
  const raw = max / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  return Array.from({ length: Math.ceil(max / step) + 1 }, (_, i) => i * step);
}

export function Legend({ items }: { items: { label: string; color: string }[] }) {
  return (
    <div className="flex flex-wrap gap-4 text-xs text-stone-600">
      {items.map((i) => (
        <span key={i.label} className="inline-flex items-center gap-1.5">
          <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: i.color }} />
          {i.label}
        </span>
      ))}
    </div>
  );
}

/** Column chart: one series, the highlighted columns in the accent, the rest in context gray. */
export function ColumnChart({ data, format, height = 200, label }: {
  data: { key: string; label: string; value: number; highlight?: boolean; note?: string }[];
  format: (n: number) => string;
  height?: number;
  label: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<Tip | null>(null);
  const pad = { l: 56, r: 8, t: 22, b: 22 };
  const plotW = width - pad.l - pad.r, plotH = height - pad.t - pad.b;
  const ts = ticks(Math.max(...data.map((d) => d.value), 0));
  const max = ts[ts.length - 1] || 1;
  const slot = plotW / Math.max(1, data.length);
  const bw = Math.min(24, slot * 0.62);
  const y = (v: number) => pad.t + plotH - (v / max) * plotH;
  // Labels need about 40px each: on a narrow screen, every second or third one, always keeping the last.
  const every = Math.max(1, Math.ceil(40 / slot));
  const showLabel = (i: number) => (data.length - 1 - i) % every === 0;
  return (
    <div ref={ref} className="relative w-full min-w-0" onPointerLeave={() => setTip(null)}>
      {width > 0 && <svg width={width} height={height} role="img" aria-label={label}>
        {ts.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} stroke={t === 0 ? VIZ.axis : VIZ.grid} strokeWidth={1} />
            <text x={pad.l - 6} y={y(t) + 3} textAnchor="end" fontSize={10} fill={VIZ.ink2}>{format(t)}</text>
          </g>
        ))}
        {data.map((d, i) => {
          const x = pad.l + slot * i + (slot - bw) / 2;
          const h = (d.value / max) * plotH;
          return (
            <g key={d.key}>
              {h > 0 && <path d={columnPath(x, y(d.value), bw, h)} fill={d.highlight ? VIZ.accent : VIZ.context} />}
              {d.highlight && d.value > 0 && <text x={x + bw / 2} y={y(d.value) - 6} textAnchor="middle" fontSize={11} fontWeight={600} fill={VIZ.ink}>{format(d.value)}</text>}
              {showLabel(i) && (
                <text x={pad.l + slot * i + slot / 2} y={height - 6} textAnchor="middle" fontSize={10} fill={VIZ.ink2}>{d.label}</text>
              )}
              {/* Hit target: the whole slot, taller than the mark. */}
              <rect x={pad.l + slot * i} y={pad.t} width={slot} height={plotH} fill="transparent"
                onPointerMove={(e) => {
                  const box = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
                  setTip({ x: e.clientX - box.left, y: e.clientY - box.top, content: <><b>{d.label}</b><div>{format(d.value)}</div>{d.note && <div className="text-stone-500">{d.note}</div>}</> });
                }} />
            </g>
          );
        })}
      </svg>}
      <TipBox tip={tip} width={width} />
    </div>
  );
}

/** Two lines over days: this period (accent) and the comparison (gray), with a crosshair. */
export function DailyLines({ data, format, curLabel, prevLabel, height = 220 }: {
  data: { day: number; sales: number | null; prevSales: number | null }[];
  format: (n: number) => string;
  curLabel: string;
  prevLabel: string;
  height?: number;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { l: 56, r: 96, t: 12, b: 22 };
  const plotW = width - pad.l - pad.r, plotH = height - pad.t - pad.b;
  const ts = ticks(Math.max(0, ...data.map((d) => Math.max(d.sales ?? 0, d.prevSales ?? 0))));
  const max = ts[ts.length - 1] || 1;
  const n = data.length;
  const x = (day: number) => pad.l + ((day - 1) / Math.max(1, n - 1)) * plotW;
  const y = (v: number) => pad.t + plotH - (v / max) * plotH;
  const path = (key: "sales" | "prevSales") =>
    data.filter((d) => d[key] !== null).map((d, i) => `${i ? "L" : "M"}${x(d.day)},${y(d[key]!)}`).join(" ");
  const lastCur = [...data].reverse().find((d) => d.sales !== null);
  const lastPrev = [...data].reverse().find((d) => d.prevSales !== null);
  const h = hover === null ? null : data[hover];
  return (
    <div ref={ref} className="relative w-full min-w-0" onPointerLeave={() => setHover(null)}>
      {width > 0 && <svg width={width} height={height} role="img" aria-label={`Daily net sales, ${curLabel} and ${prevLabel}`}
        onPointerMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const day = Math.round(((e.clientX - box.left - pad.l) / plotW) * (n - 1)) + 1;
          setHover(day >= 1 && day <= n ? day - 1 : null);
        }}>
        {ts.map((t) => (
          <g key={t}>
            <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} stroke={t === 0 ? VIZ.axis : VIZ.grid} />
            <text x={pad.l - 6} y={y(t) + 3} textAnchor="end" fontSize={10} fill={VIZ.ink2}>{format(t)}</text>
          </g>
        ))}
        {[1, 5, 10, 15, 20, 25, n].filter((d, i, a) => d <= n && a.indexOf(d) === i).map((d) => (
          <text key={d} x={x(d)} y={height - 6} textAnchor="middle" fontSize={10} fill={VIZ.ink2}>{d}</text>
        ))}
        <path d={path("prevSales")} fill="none" stroke={VIZ.context} strokeWidth={2} strokeLinejoin="round" />
        <path d={path("sales")} fill="none" stroke={VIZ.accent} strokeWidth={2} strokeLinejoin="round" />
        {/* Direct labels at the line ends, in text ink. */}
        {lastPrev && <text x={x(lastPrev.day) + 6} y={y(lastPrev.prevSales!) + 4} fontSize={10} fill={VIZ.ink2}>{prevLabel}</text>}
        {lastCur && <text x={x(lastCur.day) + 6} y={y(lastCur.sales!) + 4 + (lastPrev && Math.abs(y(lastCur.sales!) - y(lastPrev.prevSales!)) < 12 ? 12 : 0)} fontSize={10} fontWeight={600} fill={VIZ.ink}>{curLabel}</text>}
        {h && (
          <g>
            <line x1={x(h.day)} x2={x(h.day)} y1={pad.t} y2={pad.t + plotH} stroke={VIZ.axis} />
            {h.prevSales !== null && <circle cx={x(h.day)} cy={y(h.prevSales)} r={4} fill={VIZ.context} stroke="#fff" strokeWidth={2} />}
            {h.sales !== null && <circle cx={x(h.day)} cy={y(h.sales)} r={4} fill={VIZ.accent} stroke="#fff" strokeWidth={2} />}
          </g>
        )}
      </svg>}
      {h && (
        <TipBox width={width} tip={{
          x: x(h.day), y: pad.t, content: (
            <>
              <b>Day {h.day}</b>
              <div className="flex items-center gap-1.5"><span className="inline-block h-2 w-2 rounded-sm" style={{ background: VIZ.accent }} />{curLabel}: {h.sales === null ? "not yet" : format(h.sales)}</div>
              <div className="flex items-center gap-1.5"><span className="inline-block h-2 w-2 rounded-sm" style={{ background: VIZ.context }} />{prevLabel}: {h.prevSales === null ? "—" : format(h.prevSales)}</div>
            </>
          ),
        }} />
      )}
    </div>
  );
}

const DOW = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Weekday × hour heatmap of orders, sequential blue. */
export function Heatmap({ cells, format }: { cells: { dow: number; hour: number; orders: number; sales: number }[]; format: (n: number) => string }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [tip, setTip] = useState<Tip | null>(null);
  const used = cells.filter((c) => c.orders > 0).map((c) => c.hour);
  const from = Math.min(10, ...used), to = Math.max(23, ...used);
  const hours = Array.from({ length: to - from + 1 }, (_, i) => from + i);
  const max = Math.max(1, ...cells.map((c) => c.orders));
  const padL = 36, gap = 2;
  const cw = Math.max(8, (width - padL) / hours.length);
  const ch = 22;
  const color = (n: number) => (n <= 0 ? VIZ.empty : VIZ.ramp[Math.min(VIZ.ramp.length - 1, Math.floor((n / max) * VIZ.ramp.length - 1e-9))]);
  return (
    <div ref={ref} className="relative w-full min-w-0" onPointerLeave={() => setTip(null)}>
      {width > 0 && <svg width={width} height={7 * ch + 22} role="img" aria-label="Orders by weekday and hour">
        {DOW.map((d, r) => (
          <text key={d} x={0} y={r * ch + ch / 2 + 4} fontSize={10} fill={VIZ.ink2}>{d}</text>
        ))}
        {hours.map((h, i) => (
          (i % 2 === 0) && <text key={h} x={padL + i * cw + cw / 2} y={7 * ch + 14} textAnchor="middle" fontSize={10} fill={VIZ.ink2}>{h}</text>
        ))}
        {DOW.map((d, r) => hours.map((h, i) => {
          const c = cells.find((x) => x.dow === r && x.hour === h);
          const n = c?.orders ?? 0;
          return (
            <rect key={`${r}-${h}`} x={padL + i * cw + gap / 2} y={r * ch + gap / 2} width={cw - gap} height={ch - gap} rx={3} fill={color(n)}
              onPointerMove={(e) => {
                const box = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
                setTip({ x: e.clientX - box.left, y: e.clientY - box.top, content: <><b>{d} {String(h).padStart(2, "0")}:00–{String(h + 1).padStart(2, "0")}:00</b><div>{n} order{n === 1 ? "" : "s"}</div>{c && <div>{format(c.sales)}</div>}</> });
              }} />
          );
        }))}
      </svg>}
      <div className="mt-1 flex items-center gap-2 text-xs text-stone-500">
        Fewer
        {VIZ.ramp.map((c) => <span key={c} className="inline-block h-2.5 w-5 rounded-sm" style={{ background: c }} />)}
        More orders
      </div>
      <TipBox tip={tip} width={width} />
    </div>
  );
}

/** Ranked bars, one hue, with the figure and a note beside each. */
export function BarList({ rows, format }: { rows: { label: string; value: number; note?: ReactNode }[]; format: (n: number) => string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul className="space-y-2.5">
      {rows.map((r) => (
        <li key={r.label} className="text-sm" title={`${r.label}: ${format(r.value)}`}>
          <div className="flex items-baseline justify-between gap-3">
            <span>{r.label}</span>
            <span className="tabular-nums">{format(r.value)} {r.note}</span>
          </div>
          <div className="mt-1 h-2 rounded-full bg-stone-100">
            <div className="h-2 rounded-full" style={{ width: `${(r.value / max) * 100}%`, background: VIZ.accent, minWidth: r.value > 0 ? 4 : 0 }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

/** A change against an earlier period: arrow, sign and figure (never colour alone). */
export function Delta({ now, before, label, invert = false }: { now: number; before: number; label: string; invert?: boolean }) {
  if (before <= 0) {
    return <span className="text-xs text-stone-500">{now > 0 ? "new" : "—"} {label}</span>;
  }
  const pct = ((now - before) / before) * 100;
  const flat = Math.abs(pct) < 0.05;
  const good = invert ? pct < 0 : pct > 0;
  return (
    <span className="text-xs" style={{ color: flat ? VIZ.ink2 : good ? VIZ.up : VIZ.down }}>
      <span aria-hidden>{flat ? "■" : pct > 0 ? "▲" : "▼"}</span> {pct > 0 ? "+" : ""}{pct.toFixed(1)}% <span className="text-stone-500">{label}</span>
    </span>
  );
}

/** A collapsible data table: the chart's numbers, readable without colour. */
export function DataTable({ head, rows }: { head: string[]; rows: (string | number)[][] }) {
  return (
    <details className="mt-3 text-sm">
      <summary className="cursor-pointer text-xs text-stone-500 hover:text-stone-800">Show as table</summary>
      <div className="mt-2 max-h-72 overflow-auto">
        <table className="w-full text-xs">
          <thead><tr className="text-left text-stone-500">{head.map((h, i) => <th key={h} className={`py-1 ${i ? "text-right" : ""}`}>{h}</th>)}</tr></thead>
          <tbody className="divide-y divide-stone-100">
            {rows.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} className={`py-1 tabular-nums ${j ? "text-right" : ""}`}>{c}</td>)}</tr>)}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** Categorical series in fixed order (validated: blue, orange, aqua). */
export const SERIES = ["#257de0", "#f47230", "#00b894"];

/**
 * A few lines over shared x points on a fixed scale (e.g. ratings 1–5), with a crosshair and direct labels at the
 * line ends, nudged apart so they never overlap.
 */
export function MultiLines({ points, series, domain, format, height = 220, label }: {
  points: string[];
  series: { name: string; color: string; values: (number | null)[] }[];
  domain: [number, number];
  format: (n: number) => string;
  height?: number;
  label: string;
}) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { l: 36, r: 84, t: 12, b: 22 };
  const plotW = width - pad.l - pad.r, plotH = height - pad.t - pad.b;
  const n = points.length;
  const x = (i: number) => pad.l + (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
  const y = (v: number) => pad.t + plotH - ((v - domain[0]) / (domain[1] - domain[0])) * plotH;
  const ticks = Array.from({ length: domain[1] - domain[0] + 1 }, (_, i) => domain[0] + i);
  // End labels: at each series' last value, pushed apart by at least 12px.
  const ends = series.map((s) => {
    const i = s.values.map((v, k) => (v === null ? -1 : k)).filter((k) => k >= 0).at(-1);
    return { s, i, y: i === undefined ? null : y(s.values[i]!) };
  }).filter((e) => e.y !== null).sort((a, b) => a.y! - b.y!);
  for (let k = 1; k < ends.length; k++) if (ends[k].y! - ends[k - 1].y! < 12) ends[k].y = ends[k - 1].y! + 12;
  const every = Math.max(1, Math.ceil(56 / Math.max(1, plotW / Math.max(1, n - 1))));
  return (
    <div ref={ref} className="relative w-full min-w-0" onPointerLeave={() => setHover(null)}>
      {width > 0 && (
        <svg width={width} height={height} role="img" aria-label={label}
          onPointerMove={(e) => {
            const box = e.currentTarget.getBoundingClientRect();
            const i = n <= 1 ? 0 : Math.round(((e.clientX - box.left - pad.l) / plotW) * (n - 1));
            setHover(i >= 0 && i < n ? i : null);
          }}>
          {ticks.map((t) => (
            <g key={t}>
              <line x1={pad.l} x2={width - pad.r} y1={y(t)} y2={y(t)} stroke={t === domain[0] ? VIZ.axis : VIZ.grid} />
              <text x={pad.l - 6} y={y(t) + 3} textAnchor="end" fontSize={10} fill={VIZ.ink2}>{format(t)}</text>
            </g>
          ))}
          {points.map((p, i) => ((n - 1 - i) % every === 0) && (
            <text key={p} x={x(i)} y={height - 6} textAnchor="middle" fontSize={10} fill={VIZ.ink2}>{p}</text>
          ))}
          {series.map((s) => {
            const d = s.values.map((v, i) => (v === null ? null : `${x(i)},${y(v)}`));
            let path = "", pen = false;
            d.forEach((pt) => { if (pt) { path += `${pen ? "L" : "M"}${pt} `; pen = true; } else pen = false; });
            return (
              <g key={s.name}>
                <path d={path} fill="none" stroke={s.color} strokeWidth={2} strokeLinejoin="round" />
                {/* A single point still shows as a dot. */}
                {s.values.map((v, i) => v !== null && (n === 1 || (s.values[i - 1] ?? null) === null && (s.values[i + 1] ?? null) === null) && <circle key={i} cx={x(i)} cy={y(v)} r={4} fill={s.color} />)}
              </g>
            );
          })}
          {ends.map((e) => (
            <text key={e.s.name} x={x(e.i!) + 8} y={e.y! + 4} fontSize={10} fill={VIZ.ink}>{e.s.name} {format(e.s.values[e.i!]!)}</text>
          ))}
          {hover !== null && (
            <g>
              <line x1={x(hover)} x2={x(hover)} y1={pad.t} y2={pad.t + plotH} stroke={VIZ.axis} />
              {series.map((s) => s.values[hover] !== null && <circle key={s.name} cx={x(hover)} cy={y(s.values[hover]!)} r={4} fill={s.color} stroke="#fff" strokeWidth={2} />)}
            </g>
          )}
        </svg>
      )}
      {hover !== null && width > 0 && (
        <TipBox width={width} tip={{
          x: x(hover), y: pad.t, content: (
            <>
              <b>{points[hover]}</b>
              {series.map((s) => (
                <div key={s.name} className="flex items-center gap-1.5"><span className="inline-block h-2 w-2 rounded-sm" style={{ background: s.color }} />{s.name}: {s.values[hover] === null ? "—" : format(s.values[hover]!)}</div>
              ))}
            </>
          ),
        }} />
      )}
    </div>
  );
}
