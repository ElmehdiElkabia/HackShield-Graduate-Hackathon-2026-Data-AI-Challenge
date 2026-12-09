"use client";
import Link from "next/link";
import { ArrowRight, ChevronRight } from "lucide-react";
import {
  ResponsiveContainer,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
} from "recharts";
import { InfoHint } from "../kit/primitives";

type Point = { claim: string; seconds: number };

/** Dark navy performance band: headline latency, engine status, per-claim timing chart, evaluation CTA. */
export function PerformanceHero({
  latency,
  analyses,
  health,
  trend,
  fixture,
  href,
}: {
  latency: string | null;
  analyses: number;
  health?: { available: boolean; mode: string };
  trend: Point[];
  fixture: boolean;
  href: string;
}) {
  const status = health ? (health.available ? "online" : "offline") : "checking";
  const max = Math.max(0, ...trend.map((t) => t.seconds));
  return (
    <section className="vc-hero" aria-labelledby="hero-title">
      <div className="vc-hero-main">
        <h2 id="hero-title">
          AI engine performance
          <InfoHint text="Mean end-to-end analysis time per claim, across completed analyses in the selected range." />
        </h2>
        <div className="vc-hero-value">
          <strong>
            {latency ?? "—"}
            {latency && <em>s</em>}
          </strong>
          <span className={"vc-status is-" + status} role="status">
            <i aria-hidden />
            {status === "checking" ? "Checking" : status === "online" ? "Online" : "Offline"}
          </span>
        </div>
        <Link className="vc-hero-sub" href={href}>
          Average latency across {analyses} {analyses === 1 ? "analysis" : "analyses"}
          <ChevronRight size={18} aria-hidden />
        </Link>
      </div>
      <figure className="vc-hero-chart">
        <figcaption>
          <i aria-hidden />
          {fixture ? "Synthetic fixture timings" : "Analysis time per claim"}
        </figcaption>
        {trend.length ? (
          <ResponsiveContainer width="100%" height={112}>
            <AreaChart data={trend} margin={{ top: 6, right: 14, bottom: 0, left: 0 }}>
              <defs>
                <linearGradient id="heroStroke" x1="0" y1="0" x2="1" y2="0">
                  <stop offset="0%" stopColor="#5ed3e6" />
                  <stop offset="100%" stopColor="#3b82f6" />
                </linearGradient>
                <linearGradient id="heroFill" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor="#3b82f6" stopOpacity={0.32} />
                  <stop offset="100%" stopColor="#3b82f6" stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid vertical={false} stroke="#ffffff" strokeOpacity={0.14} strokeDasharray="3 5" />
              <XAxis
                dataKey="claim"
                tick={{ fill: "#c7d3ea", fontSize: 12 }}
                tickLine={false}
                axisLine={{ stroke: "#ffffff", strokeOpacity: 0.22 }}
                interval="preserveStartEnd"
                tickMargin={8}
              />
              <YAxis
                width={44}
                domain={[0, Math.max(1, Math.ceil(max * 1.25 * 10) / 10)]}
                tickFormatter={(v: number) => v.toFixed(1) + "s"}
                tick={{ fill: "#c7d3ea", fontSize: 12 }}
                tickLine={false}
                axisLine={{ stroke: "#ffffff", strokeOpacity: 0.22 }}
                tickCount={3}
              />
              <Tooltip
                cursor={{ stroke: "#ffffff", strokeOpacity: 0.25 }}
                contentStyle={{
                  borderRadius: 8,
                  border: "1px solid #e2e8f0",
                  fontSize: 12,
                  color: "#0f172a",
                }}
                formatter={(v) => [Number(v).toFixed(2) + " s", "Analysis time"]}
              />
              <Area
                type="monotone"
                dataKey="seconds"
                stroke="url(#heroStroke)"
                strokeWidth={2.5}
                fill="url(#heroFill)"
                dot={false}
                activeDot={{ r: 4, fill: "#93c5fd", stroke: "#0b1f4a" }}
                isAnimationActive={false}
              />
            </AreaChart>
          </ResponsiveContainer>
        ) : (
          <p className="vc-hero-empty">No recorded timings in this range.</p>
        )}
      </figure>
      <Link className="vc-hero-cta" href={href}>
        Explore evaluation <ArrowRight size={17} aria-hidden />
      </Link>
    </section>
  );
}
