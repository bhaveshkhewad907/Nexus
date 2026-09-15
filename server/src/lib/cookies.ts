import { Request, Response } from "express";
import { getEnvironment } from "../config/environment";

export const ACCESS_COOKIE = "nexus_access";
export const REFRESH_COOKIE = "nexus_refresh";
export const CSRF_COOKIE = "nexus_csrf";

export const parseCookies = (cookieHeader?: string): Record<string, string> => {
  if (!cookieHeader) return {};

  return cookieHeader.split(";").reduce<Record<string, string>>((cookies, part) => {
    const separator = part.indexOf("=");
    if (separator < 1) return cookies;
    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    try {
      cookies[key] = decodeURIComponent(value);
    } catch {
      // Ignore malformed cookie values rather than crashing request handling.
    }
    return cookies;
  }, {});
};

export const getRequestCookie = (req: Request, name: string): string | undefined =>
  parseCookies(req.headers.cookie)[name];

const sharedOptions = () => {
  const environment = getEnvironment();
  return {
    secure: environment.isProduction,
    sameSite: environment.isProduction ? ("none" as const) : ("lax" as const),
  };
};

export const setAccessCookie = (res: Response, token: string): void => {
  const environment = getEnvironment();
  res.cookie(ACCESS_COOKIE, token, {
    ...sharedOptions(),
    httpOnly: true,
    path: "/",
    maxAge: environment.accessTokenTtlMinutes * 60_000,
  });
};

export const setRefreshCookie = (res: Response, token: string): void => {
  const environment = getEnvironment();
  res.cookie(REFRESH_COOKIE, token, {
    ...sharedOptions(),
    httpOnly: true,
    path: "/api/user",
    maxAge: environment.refreshSessionTtlDays * 86_400_000,
  });
};

export const setCsrfCookie = (res: Response, token: string): void => {
  res.cookie(CSRF_COOKIE, token, {
    ...sharedOptions(),
    httpOnly: false,
    path: "/",
    maxAge: 24 * 60 * 60_000,
  });
};

export const clearAuthCookies = (res: Response): void => {
  res.clearCookie(ACCESS_COOKIE, { ...sharedOptions(), httpOnly: true, path: "/" });
  res.clearCookie(REFRESH_COOKIE, { ...sharedOptions(), httpOnly: true, path: "/api/user" });
};
