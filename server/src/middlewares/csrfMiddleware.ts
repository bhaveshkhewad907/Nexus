import { randomBytes, timingSafeEqual } from "crypto";
import { NextFunction, Request, Response } from "express";
import { CSRF_COOKIE, getRequestCookie, setCsrfCookie } from "../lib/cookies";
import { sendApiError } from "../lib/apiError";
import { telemetry } from "../config/telemetry";

const CSRF_HEADER = "x-csrf-token";

export const createCsrfToken = (): string => randomBytes(32).toString("base64url");

export const rotateCsrfToken = (res: Response): string => {
  const csrfToken = createCsrfToken();
  setCsrfCookie(res, csrfToken);
  return csrfToken;
};

export const issueCsrfToken = (_req: Request, res: Response): void => {
  const csrfToken = rotateCsrfToken(res);
  res.status(200).json({ csrfToken });
};

export const requireCsrf = (req: Request, res: Response, next: NextFunction): void => {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) {
    next();
    return;
  }

  const cookieToken = getRequestCookie(req, CSRF_COOKIE);
  const headerToken = req.header(CSRF_HEADER);

  if (!cookieToken || !headerToken) {
    telemetry.increment("nexus_csrf_rejections_total", "Rejected CSRF proofs", { reason: "missing" });
    sendApiError(res, 403, "CSRF_REQUIRED", "CSRF validation failed");
    return;
  }

  const cookieBuffer = Buffer.from(cookieToken);
  const headerBuffer = Buffer.from(headerToken);
  if (cookieBuffer.length !== headerBuffer.length || !timingSafeEqual(cookieBuffer, headerBuffer)) {
    telemetry.increment("nexus_csrf_rejections_total", "Rejected CSRF proofs", { reason: "invalid" });
    sendApiError(res, 403, "CSRF_INVALID", "CSRF validation failed");
    return;
  }

  next();
};
