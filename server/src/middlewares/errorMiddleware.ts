import { Request, Response, NextFunction } from "express";
import { AppError, sendApiError } from "../lib/apiError";
import { logger } from "../config/logger";

// Fallback for URLs that don't exist
export const notFound = (req: Request, res: Response, next: NextFunction) => {
  const error = new AppError(404, "ROUTE_NOT_FOUND", "The requested route was not found");
  next(error);
};

// Global error catcher
export const errorHandler = (
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction,
) => {
  const appError = err instanceof AppError ? err : null;
  const status = appError?.status ?? 500;
  const code = appError?.code ?? "INTERNAL_ERROR";
  const message = appError?.message ?? "An unexpected server error occurred";

  logger.error("http.request.failed", {
    requestId: res.locals.requestId,
    method: req.method,
    path: req.path,
    statusCode: status,
    errorCode: code,
  });
  sendApiError(res, status, code, message, appError?.details);
};
