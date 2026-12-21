import { g } from "../../lib/format";

/**
 * Small server-rendered SVG charts (no client JavaScript, no chart library).
 * Each mark carries a <title>, which browsers show as a tooltip on hover and
 * long-press, and every chart has a table or numbers next to it.
 */

const W = 520;
const H = 210;
const PAD = { l: 74, r: 10, t: 12, b: 26 };

export interface XY {
  x: number; // epoch ms
  y: number; // copper or units
  label: string; // tooltip text
}

/** 3 to 5 round tick values covering [lo, hi]. */
export function niceTicks(lo: number, hi: number, count = 4, fractional = false): number[] {
  if (lo === hi) {
    const pad = Math.max(1, Math.abs(lo) * 0.1);
    lo -= pad;
    hi += pad;
  }
  const raw = (hi - lo) / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = Math.max(1, [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? 10 * mag);
  const out: number[] = [];
  // Copper ticks stay whole; fractional charts (index points) keep steps like 2.5.
  const snap = (v: number) => (fractional ? Number(v.toFixed(6)) : Math.round(v));
  for (let v = Math.floor(lo / step) * step; v <= hi + step * 0.001; v += step) out.push(snap(v));
  if (out[out.length - 1]! < hi) out.push(snap(out[out.length - 1]! + step));
  return out;
}

const shortDate = (ms: number) => new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function LineChart({
  points,
  title,
  format = g,
  xLabel = (ms) => shortDate(ms),
  zero = false,
  fractional = false,
}: {
  points: XY[];
  title: string;
  format?: (v: number) => string;
  xLabel?: (ms: number) => string;
  /** Include 0 on the y axis (for balances; prices zoom to their range). */
  zero?: boolean;
  /** Allow fractional tick steps (index levels), not only whole copper. */
  fractional?: boolean;
}) {
  if (points.length < 2) return <p className="muted chart-empty">Not enough data for a chart yet.</p>;
  const ys = points.map((p) => p.y);
  const ticks = niceTicks(zero ? Math.min(0, ...ys) : Math.min(...ys), zero ? Math.max(0, ...ys) : Math.max(...ys), 4, fractional);
  const yLo = ticks[0]!;
  const yHi = ticks[ticks.length - 1]!;
  const x0 = points[0]!.x;
  const x1 = points[points.length - 1]!.x;
  const sx = (x: number) => PAD.l + ((x - x0) / Math.max(1, x1 - x0)) * (W - PAD.l - PAD.r);
  const sy = (y: number) => PAD.t + (1 - (y - yLo) / Math.max(1, yHi - yLo)) * (H - PAD.t - PAD.b);
  const d = points.map((p, i) => `${i ? "L" : "M"}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join("");
  const area = `${d}L${sx(x1).toFixed(1)},${sy(yLo)}L${sx(x0).toFixed(1)},${sy(yLo)}Z`;
  const last = points[points.length - 1]!;
  const slot = (W - PAD.l - PAD.r) / points.length;
  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={sy(t)} y2={sy(t)} className="grid-line" />
            <text x={PAD.l - 6} y={sy(t) + 4} textAnchor="end" className="axis">{format(t)}</text>
          </g>
        ))}
        {[x0, (x0 + x1) / 2, x1].map((x, i) => (
          <text key={i} x={sx(x)} y={H - 8} textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"} className="axis">{xLabel(x)}</text>
        ))}
        <path d={area} className="area" />
        <path d={d} className="line" />
        <circle cx={sx(last.x)} cy={sy(last.y)} r={4} className="dot" />
        {points.map((p, i) => (
          <rect key={i} x={sx(p.x) - slot / 2} y={PAD.t} width={slot} height={H - PAD.t - PAD.b} className="hit">
            <title>{p.label}</title>
          </rect>
        ))}
      </svg>
    </figure>
  );
}

/** Bars up from zero for gains and down for losses; color plus the sign in the tooltip. */
export function BarChart({ bars, title, xLabel = (ms) => shortDate(ms) }: { bars: XY[]; title: string; xLabel?: (ms: number) => string }) {
  if (!bars.length) return null;
  const ys = bars.map((b) => b.y);
  const ticks = niceTicks(Math.min(0, ...ys), Math.max(0, ...ys), 3);
  const yLo = ticks[0]!;
  const yHi = ticks[ticks.length - 1]!;
  const sy = (y: number) => PAD.t + (1 - (y - yLo) / Math.max(1, yHi - yLo)) * (H - PAD.t - PAD.b);
  const slot = (W - PAD.l - PAD.r) / bars.length;
  const bw = Math.max(2, slot - 2);
  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={sy(t)} y2={sy(t)} className={t === 0 ? "zero-line" : "grid-line"} />
            <text x={PAD.l - 6} y={sy(t) + 4} textAnchor="end" className="axis">{g(t)}</text>
          </g>
        ))}
        {[0, Math.floor(bars.length / 2), bars.length - 1].map((i, k) => (
          <text key={k} x={PAD.l + slot * i + slot / 2} y={H - 8} textAnchor={k === 0 ? "start" : k === 2 ? "end" : "middle"} className="axis">{xLabel(bars[i]!.x)}</text>
        ))}
        {bars.map((b, i) => {
          const top = sy(Math.max(0, b.y));
          const h = Math.abs(sy(b.y) - sy(0));
          return (
            <g key={i}>
              {b.y !== 0 && <rect x={PAD.l + slot * i + (slot - bw) / 2} y={top} width={bw} height={Math.max(1, h)} rx={Math.min(2, bw / 2)} className={b.y > 0 ? "bar-pos" : "bar-neg"} />}
              <rect x={PAD.l + slot * i} y={PAD.t} width={slot} height={H - PAD.t - PAD.b} className="hit">
                <title>{b.label}</title>
              </rect>
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

/** Tiny trend line for tables; decorative, the numbers sit beside it. */
export function Sparkline({ values }: { values: number[] }) {
  const v = values.filter((x) => x > 0);
  if (v.length < 2) return <span className="muted">–</span>;
  const lo = Math.min(...v);
  const hi = Math.max(...v);
  const w = 80;
  const h = 22;
  const d = v.map((y, i) => `${i ? "L" : "M"}${((i / (v.length - 1)) * (w - 2) + 1).toFixed(1)},${(h - 2 - ((y - lo) / Math.max(1, hi - lo)) * (h - 4)).toFixed(1)}`).join("");
  return (
    <svg className="spark" width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true">
      <path d={d} className="line" />
    </svg>
  );
}
