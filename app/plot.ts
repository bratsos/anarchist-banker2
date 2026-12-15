// Keep a zero baseline even when refunds make a month negative.
export function scale(values: number[]) {
  const high = Math.max(0, ...values),
    low = Math.min(0, ...values);
  const power = 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, high - low) / 4)));
  const steps = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10, 15, 20].map((n) => Math.ceil(n * power));
  const step = steps.find((n) => Math.ceil(high / n) - Math.floor(low / n) <= 4) ?? 20 * power;
  const min = Math.floor(low / step) * step,
    max = Math.max(min + step, Math.ceil(high / step) * step);
  return {
    min,
    max,
    span: max - min,
    ticks: Array.from({ length: 1 + (max - min) / step }, (_, i) => min + i * step),
  };
}
const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 2 });
export const tick = (cents: number) =>
  compact
    .format(cents / 100)
    .toLowerCase()
    .replace("-", "−");
