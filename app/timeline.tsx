import { useState } from "react";
import { Link } from "react-router";
import type { Entry } from "../core/ledger.ts";
import { lastDay, money, months, periodName, shortDate } from "../core/money.ts";
import { Mark } from "./marks.tsx";
import { link } from "./book.tsx";
import { scale, tick } from "./plot.ts";

export const metrics = { expense: "Spending", income: "Income", net: "Cash flow" };
export type Metric = keyof typeof metrics;
function timeline(period: string, rows: Entry[], metric: Metric, group: string, bars: boolean) {
  const annual = period.length === 4;
  const length = annual ? 12 : Number(lastDay(period).slice(-2));
  const points = Array.from({ length }, (_, i) => ({
    date: period + "-" + String(i + 1).padStart(2, "0"),
    recorded: !annual,
    change: 0,
    amount: 0,
    entries: [] as Entry[],
  }));
  for (const r of rows) {
    const point = points[Number(r.date.slice(period.length + 1, period.length + 3)) - 1];
    point.recorded = true;
    if (
      r.chf === null ||
      (group && group !== r.group) ||
      (metric === "net" ? !["income", "expense"].includes(r.flow) : r.flow !== metric)
    )
      continue;
    point.entries.push(r);
    point.change += metric === "expense" ? -r.chf : r.chf;
  }
  let cumulative = 0;
  for (const p of points) {
    cumulative += p.change;
    p.amount = bars ? p.change : cumulative;
  }
  return points;
}
type Series = ReturnType<typeof timeline>;

function markerName(r: Entry) {
  const name = r.merchant || r.description;
  if (/\b(rent|miete)\b/i.test(name)) return "Rent";
  if (/\b(swiss|flight|airlines?)\b/i.test(name)) return "Flight";
  return name.length < 13 ? name : r.group;
}

// A monotone curve passes through the real daily totals without adding peaks.
function path(points: { x: number; y: number }[]) {
  let d = "";
  function tilt(i: number) {
    if (i === 0 || i === points.length - 1) return 0;
    const a = points[i].y - points[i - 1].y,
      b = points[i + 1].y - points[i].y;
    return a * b > 0 ? Math.sign(a) * Math.min(Math.abs(a), Math.abs(b)) * 0.39 : 0;
  }
  for (const [i, { x, y }] of points.entries()) {
    if (!i) {
      d = "M" + x + " " + y;
      continue;
    }
    const prev = points[i - 1],
      q = (x - prev.x) * 0.4;
    d += ` C${prev.x + q} ${prev.y + tilt(i - 1)} ${x - q} ${y - tilt(i)} ${x} ${y}`;
  }
  return d;
}

type Props = {
  period: string;
  prior: string;
  rows: Entry[];
  before: Entry[];
  metric: Metric;
  group: string;
  bars: boolean;
  inspect: (r: Entry) => void;
  choose: (date: string) => void;
};
export default function Timeline({
  period,
  prior,
  rows,
  before,
  metric,
  group,
  bars,
  inspect,
  choose,
}: Props) {
  const [hover, setHover] = useState<number>();
  const annual = period.length === 4;
  const current = timeline(period, rows, metric, group, bars);
  const last = before.length ? timeline(prior, before, metric, group, bars) : [];
  const { min, span, ticks } = scale([...current, ...last].map((p) => p.amount));
  const width = 1000,
    height = 250;
  const x = (i: number, n = current.length) => (bars ? (i + 0.5) / n : i / (n - 1)) * width;
  const y = (v: number) => height * (1 - (v - min) / span);
  const left = (i: number) => (x(i) / width) * 100 + "%";
  const top = (v: number) => (y(v) / height) * 100 + "%";
  function graph(series: Series, muted: boolean) {
    if (bars)
      return series.map(
        (p, i) =>
          p.recorded && (
            <rect
              key={i}
              x={x(i, series.length) - (width * (muted ? 0.33 : 0.26)) / series.length}
              y={Math.min(y(0), y(p.amount))}
              width={(width * (muted ? 0.66 : 0.52)) / series.length}
              height={Math.abs(y(0) - y(p.amount))}
              rx="3"
              fill={muted ? "var(--past)" : "var(--ring)"}
              opacity={muted ? 0.42 : 1}
            />
          ),
      );
    const segments: { x: number; y: number }[][] = [];
    for (const [i, p] of series.entries())
      if (p.recorded) {
        if (!series[i - 1]?.recorded) segments.push([]);
        segments[segments.length - 1].push({ x: x(i, series.length), y: y(p.amount) });
      }
    return segments.map((points, i) => {
      const line = path(points);
      const fill = line + ` L${points[points.length - 1].x} ${y(0)} L${points[0].x} ${y(0)} Z`;
      const ink = muted ? "var(--past)" : "var(--ring)";
      return (
        <g key={i}>
          {!muted && <path d={fill} fill="url(#spending-ink)" />}
          <path
            d={line}
            stroke={ink}
            strokeWidth={muted ? 1.55 : 2.2}
            strokeDasharray={muted ? "4 5" : undefined}
            fill="none"
            vectorEffect="non-scaling-stroke"
          />
          {points.length === 1 && <circle cx={points[0].x} cy={points[0].y} r="4" fill={ink} />}
        </g>
      );
    });
  }
  const pins: { row: Entry; i: number }[] = [];
  if (!annual && !bars) {
    const entries = current
      .flatMap((p, i) => p.entries.map((row) => ({ row, i })))
      .sort((a, b) => Math.abs(b.row.chf ?? 0) - Math.abs(a.row.chf ?? 0));
    for (const item of entries) {
      if (pins.length >= 2) break;
      if (
        item.i < 3 ||
        item.i >= current.length - 3 ||
        pins.some((p) => Math.abs(p.i - item.i) < 6) ||
        Math.abs(item.row.chf ?? 0) < span * 0.04
      )
        continue;
      pins.push(item);
    }
  }
  const active = hover === undefined ? undefined : current[hover];
  const pos = active && hover !== undefined ? hover : current.findLastIndex((p) => p.recorded);
  const month = months[Number(period.slice(5)) - 1]?.slice(0, 3);
  const labels = annual ? current.map((_, i) => i) : [0, 4, 9, 14, 19, 24, current.length - 1];
  return (
    <div
      className="timeline"
      aria-label={metrics[metric] + " in " + periodName(period)}
      onMouseLeave={() => setHover(undefined)}
    >
      <div className="plot">
        {ticks.map((n) => (
          <span className="plot-guide" key={n} data-zero={n === 0} style={{ top: top(n) }}>
            <span>{tick(n)}</span>
          </span>
        ))}
        <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" aria-hidden>
          <defs>
            <linearGradient id="spending-ink" x2="0" y2="1">
              <stop stopColor="var(--ring)" stopOpacity=".26" />
              <stop offset="1" stopColor="var(--ring)" stopOpacity=".008" />
            </linearGradient>
          </defs>
          {graph(last, true)}
          {graph(current, false)}
        </svg>
        {labels.map((i, j) => (
          <span
            key={i}
            className="plot-label"
            data-mid={j % 2 === 1}
            style={{
              left: left(i),
              transform: !j ? "none" : j === labels.length - 1 ? "translateX(-100%)" : "translateX(-50%)",
            }}
          >
            {annual ? months[i].slice(0, 3) : month + " " + (i + 1)}
          </span>
        ))}
        <div className="plot-targets" onBlur={() => setHover(undefined)}>
          {current.map(({ date, recorded, change, amount }, i) => {
            const label =
              periodName(date) +
              " · " +
              (recorded
                ? money(change) + (bars ? "" : " · " + money(amount) + " running total")
                : "No records");
            const common = {
              "aria-label": label,
              onMouseEnter: () => setHover(i),
              onFocus: () => setHover(i),
            };
            return annual ? (
              <button {...common} key={date} onClick={() => choose(date)} />
            ) : (
              <Link {...common} key={date} to={link({ period: date, scope: metric, group })} />
            );
          })}
        </div>
        {pins.map(({ row, i }) => (
          <button
            className="event-pin"
            key={row.id}
            data-low={y(current[i].amount) < height * 0.37}
            style={{ left: left(i), top: top(current[i].amount) }}
            onMouseEnter={() => setHover(undefined)}
            onClick={() => inspect(row)}
            title={(row.merchant || row.description) + " · " + money(row.chf)}
          >
            <Mark name={row.merchant || row.description} category={row.category} size={21} />
            <span>{markerName(row)}</span>
          </button>
        ))}
        {!bars && pos >= 0 && current[pos].recorded && (
          <i className="plot-end" style={{ left: left(pos), top: top(current[pos].amount) }} />
        )}
        {hover !== undefined && active && (
          <div className="plot-hover" style={{ left: left(hover) }}>
            <div
              style={{
                left: hover < current.length / 2 ? 9 : undefined,
                right: hover >= current.length / 2 ? 9 : undefined,
              }}
            >
              <strong>{annual ? periodName(active.date) : shortDate(active.date, true)}</strong>
              {!active.recorded ? (
                <small>No records</small>
              ) : (
                <>
                  <span>
                    {bars ? "Total" : "Running total"} <b>{money(active.amount)}</b>
                  </span>
                  {!bars && (
                    <span>
                      {annual ? "This month" : "This day"} <b>{money(active.change)}</b>
                    </span>
                  )}
                </>
              )}
              {last[hover]?.recorded && (
                <span>
                  {annual ? prior : shortDate(last[hover].date)} <b>{money(last[hover].amount)}</b>
                </span>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
