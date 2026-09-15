import type { Request, Response } from "express";
import { timingSafeEqual } from "node:crypto";
import { getEnvironment } from "./environment";

type Labels = Record<string, string | number>;
type MetricType = "counter" | "gauge";
interface MetricValue { type: MetricType; help: string; labels: Labels; value: number }
interface HistogramValue { help: string; labels: Labels; sum: number; count: number; buckets: Map<number, number> }

const values = new Map<string, MetricValue>();
const histograms = new Map<string, HistogramValue>();
const DEFAULT_BUCKETS = [5, 10, 25, 50, 100, 250, 500, 1_000, 2_500, 5_000, 10_000];
const keyOf = (name: string, labels: Labels) => `${name}:${JSON.stringify(Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)))}`;
const safeName = (value: string) => value.replace(/[^a-zA-Z0-9_:]/g, "_");
const escapeLabel = (value: string | number) => String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
const renderLabels = (labels: Labels) => Object.keys(labels).length ? `{${Object.entries(labels).sort(([a], [b]) => a.localeCompare(b)).map(([key, value]) => `${safeName(key)}="${escapeLabel(value)}"`).join(",")}}` : "";

export const telemetry = {
  increment(name: string, help: string, labels: Labels = {}, amount = 1): void {
    const key = keyOf(name, labels); const current = values.get(key);
    values.set(key, { type: "counter", help, labels, value: (current?.value ?? 0) + amount });
  },
  gauge(name: string, help: string, labels: Labels, value: number): void {
    values.set(keyOf(name, labels), { type: "gauge", help, labels, value });
  },
  observe(name: string, help: string, labels: Labels, value: number, buckets = DEFAULT_BUCKETS): void {
    const key = keyOf(name, labels); const current = histograms.get(key) ?? { help, labels, sum: 0, count: 0, buckets: new Map(buckets.map((bucket) => [bucket, 0])) };
    current.sum += value; current.count += 1;
    for (const bucket of buckets) if (value <= bucket) current.buckets.set(bucket, (current.buckets.get(bucket) ?? 0) + 1);
    histograms.set(key, current);
  },
  render(): string {
    const lines: string[] = [];
    const described = new Set<string>();
    for (const [key, metric] of [...values].sort(([a], [b]) => a.localeCompare(b))) {
      const name = safeName(key.slice(0, key.indexOf(":")));
      if (!described.has(name)) { lines.push(`# HELP ${name} ${metric.help}`, `# TYPE ${name} ${metric.type}`); described.add(name); }
      lines.push(`${name}${renderLabels(metric.labels)} ${metric.value}`);
    }
    for (const [key, metric] of [...histograms].sort(([a], [b]) => a.localeCompare(b))) {
      const name = safeName(key.slice(0, key.indexOf(":")));
      if (!described.has(name)) { lines.push(`# HELP ${name} ${metric.help}`, `# TYPE ${name} histogram`); described.add(name); }
      for (const [bucket, count] of metric.buckets) lines.push(`${name}_bucket${renderLabels({ ...metric.labels, le: bucket })} ${count}`);
      lines.push(`${name}_bucket${renderLabels({ ...metric.labels, le: "+Inf" })} ${metric.count}`);
      lines.push(`${name}_sum${renderLabels(metric.labels)} ${metric.sum}`, `${name}_count${renderLabels(metric.labels)} ${metric.count}`);
    }
    return `${lines.join("\n")}\n`;
  },
  resetForTests(): void { values.clear(); histograms.clear(); },
};

export const normalizeHttpPath = (path: string): string => path
  .replace(/[0-9a-f]{24}/gi, ":id")
  .replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, ":uuid")
  .replace(/\/\d+(?=\/|$)/g, "/:number")
  .slice(0, 160);

const secureEqual = (provided: string, configured: string): boolean => {
  const left = Buffer.from(provided); const right = Buffer.from(configured);
  return left.length === right.length && timingSafeEqual(left, right);
};

export const getMetrics = (req: Request, res: Response): void => {
  const configuration = getEnvironment().observability;
  const authorization = req.header("authorization") ?? "";
  const token = authorization.startsWith("Bearer ") ? authorization.slice(7) : "";
  if (!configuration.metricsEnabled || !configuration.metricsToken || !secureEqual(token, configuration.metricsToken)) {
    res.status(404).json({ message: "Not found" }); return;
  }
  res.setHeader("Cache-Control", "no-store");
  res.type("text/plain; version=0.0.4; charset=utf-8").send(telemetry.render());
};
