export { formatMoney as g } from "@fgl/core";
export function pct(bps: number): string {
  return `${(bps / 100).toFixed(1)}%`;
}
