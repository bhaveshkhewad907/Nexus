import { randomBytes, randomUUID } from "crypto";
import { NextFunction, Request, Response } from "express";
import { logger } from "../config/logger";
import { normalizeHttpPath, telemetry } from "../config/telemetry";

export const requestContext = (req: Request, res: Response, next: NextFunction): void => {
  const suppliedId = req.header("x-request-id");
  const requestId = suppliedId && /^[A-Za-z0-9_-]{8,128}$/.test(suppliedId)
    ? suppliedId
    : randomUUID();
  const startedAt = process.hrtime.bigint();
  const suppliedTrace = req.header("traceparent");
  const traceMatch = suppliedTrace?.match(/^00-([0-9a-f]{32})-([0-9a-f]{16})-([0-9a-f]{2})$/i);
  const traceId = traceMatch?.[1]?.toLowerCase() ?? randomBytes(16).toString("hex");
  const spanId = randomBytes(8).toString("hex");

  res.locals.requestId = requestId;
  res.locals.traceId = traceId;
  res.setHeader("x-request-id", requestId);
  res.setHeader("traceparent", `00-${traceId}-${spanId}-01`);

  res.once("finish", () => {
    const durationMs = Number(process.hrtime.bigint() - startedAt) / 1_000_000;
    const route = normalizeHttpPath(req.originalUrl.split("?", 1)[0] || req.path);
    const labels = { method: req.method, route, status: res.statusCode };
    telemetry.increment("nexus_http_requests_total", "Completed HTTP requests", labels);
    telemetry.observe("nexus_http_request_duration_ms", "HTTP request duration in milliseconds", { method: req.method, route }, durationMs);
    if (res.locals.errorCode) telemetry.increment("nexus_http_errors_total", "HTTP API errors by stable code", { route, code: String(res.locals.errorCode) });
    logger.info("http.request.completed", {
      requestId,
      traceId,
      spanId,
      method: req.method,
      path: route,
      statusCode: res.statusCode,
      durationMs: Math.round(durationMs),
    });
  });

  next();
};
