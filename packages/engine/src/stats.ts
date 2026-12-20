export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : Math.floor((s[mid - 1]! + s[mid]!) / 2);
}

export function quantile(values: readonly number[], q: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const idx = Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))));
  return s[idx]!;
}

/** Median absolute deviation. */
export function mad(values: readonly number[]): number | null {
  const m = median(values);
  if (m === null) return null;
  return median(values.map((v) => Math.abs(v - m)));
}

export interface RobustSummary {
  samples: number;
  median: number | null;
  low: number | null; // 10th percentile
  high: number | null; // 90th percentile
  /** MAD / median, a robust dispersion measure (0 = stable). */
  dispersion: number | null;
}

export function summarize(values: readonly number[]): RobustSummary {
  const m = median(values);
  const d = mad(values);
  return {
    samples: values.length,
    median: m,
    low: quantile(values, 0.1),
    high: quantile(values, 0.9),
    dispersion: m && d !== null ? d / m : null,
  };
}
