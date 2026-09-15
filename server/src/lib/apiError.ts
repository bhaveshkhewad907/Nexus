import { Response } from "express";

export interface ApiErrorBody {
  message: string;
  errors?: unknown;
  error: {
    code: string;
    message: string;
    requestId: string;
    details?: unknown;
  };
}

export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
  }
}

export const sendApiError = (
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: unknown,
): void => {
  res.locals.errorCode = code;
  const body: ApiErrorBody = {
    message,
    ...(Array.isArray(details) ? { errors: details } : {}),
    error: {
      code,
      message,
      requestId: res.locals.requestId ?? "unavailable",
      ...(details === undefined ? {} : { details }),
    },
  };
  res.status(status).json(body);
};
