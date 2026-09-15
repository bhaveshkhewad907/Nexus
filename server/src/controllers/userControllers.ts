import { NextFunction, Request, Response } from "express";
import bcrypt from "bcryptjs";
import { User } from "../models/userModel";
import { AuthRequest } from "../middlewares/authMiddleware";
import { MAX_SEARCH_LENGTH } from "../config/limits";
import { AppError, sendApiError } from "../lib/apiError";
import {
  clearAuthCookies,
  getRequestCookie,
  REFRESH_COOKIE,
  setAccessCookie,
  setRefreshCookie,
} from "../lib/cookies";
import {
  createSession,
  revokeSessionFromRefreshToken,
  rotateRefreshToken,
} from "../services/sessionService";
import { rotateCsrfToken } from "../middlewares/csrfMiddleware";
import { logger } from "../config/logger";
import { telemetry } from "../config/telemetry";

const publicUser = (user: { _id: unknown; name: string; email: string; pic: string }) => ({
  _id: String(user._id),
  name: user.name,
  email: user.email,
  pic: user.pic,
});

const establishSession = async (userId: string, res: Response): Promise<string> => {
  const session = await createSession(userId);
  setAccessCookie(res, session.accessToken);
  setRefreshCookie(res, session.refreshToken);
  return rotateCsrfToken(res);
};

export const registerUser = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { name, email, password, pic } = req.body as {
      name: string;
      email: string;
      password: string;
      pic?: string;
    };

    if (await User.exists({ email })) {
      sendApiError(res, 409, "EMAIL_ALREADY_REGISTERED", "An account with this email already exists");
      return;
    }

    const hashedPassword = await bcrypt.hash(password, 12);
    const user = await User.create({ name, email, password: hashedPassword, pic });
    const csrfToken = await establishSession(user._id.toString(), res);
    res.status(201).json({ user: publicUser(user), csrfToken });
  } catch (error) {
    next(error);
  }
};

export const authUser = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const { email, password } = req.body as { email: string; password: string };
    const user = await User.findOne({ email }).select("+password");

    if (!user || !(await bcrypt.compare(password, user.password as string))) {
      sendApiError(res, 401, "INVALID_CREDENTIALS", "Invalid email or password");
      return;
    }

    const csrfToken = await establishSession(user._id.toString(), res);
    res.status(200).json({ user: publicUser(user), csrfToken });
  } catch (error) {
    next(error);
  }
};

export const refreshUserSession = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    const currentRefreshToken = getRequestCookie(req, REFRESH_COOKIE);
    if (!currentRefreshToken) {
      telemetry.increment("nexus_session_events_total", "Session refresh and revocation outcomes", { action: "refresh", outcome: "missing" });
      clearAuthCookies(res);
      sendApiError(res, 401, "REFRESH_REQUIRED", "Your session cannot be refreshed");
      return;
    }

    const result = await rotateRefreshToken(currentRefreshToken);
    if (!result.ok) {
      telemetry.increment("nexus_session_events_total", "Session refresh and revocation outcomes", { action: "refresh", outcome: result.reason });
      clearAuthCookies(res);
      logger.warn("auth.refresh.rejected", {
        requestId: res.locals.requestId,
        reason: result.reason,
      });
      sendApiError(
        res,
        401,
        result.reason === "reused" ? "REFRESH_REUSE_DETECTED" : "SESSION_INVALID",
        "Your session is no longer valid",
      );
      return;
    }

    const user = await User.findById(result.userId);
    if (!user) {
      await revokeSessionFromRefreshToken(result.refreshToken);
      clearAuthCookies(res);
      sendApiError(res, 401, "SESSION_INVALID", "Your session is no longer valid");
      return;
    }

    setAccessCookie(res, result.accessToken);
    setRefreshCookie(res, result.refreshToken);
    const csrfToken = rotateCsrfToken(res);
    telemetry.increment("nexus_session_events_total", "Session refresh and revocation outcomes", { action: "refresh", outcome: "success" });
    res.status(200).json({ user: publicUser(user), csrfToken });
  } catch (error) {
    next(error);
  }
};

export const logoutUser = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
  try {
    await revokeSessionFromRefreshToken(getRequestCookie(req, REFRESH_COOKIE));
    telemetry.increment("nexus_session_events_total", "Session refresh and revocation outcomes", { action: "revoke", outcome: "logout" });
    clearAuthCookies(res);
    const csrfToken = rotateCsrfToken(res);
    res.status(200).json({ ok: true, csrfToken });
  } catch (error) {
    next(error);
  }
};

export const getCurrentUser = (req: AuthRequest, res: Response): void => {
  if (!req.user) {
    throw new AppError(401, "AUTH_REQUIRED", "Authentication is required");
  }
  res.status(200).json({ user: publicUser(req.user) });
};

export const allUsers = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const validatedQuery = res.locals.validatedQuery as { search?: string } | undefined;
    const search = validatedQuery?.search?.trim().slice(0, MAX_SEARCH_LENGTH);
    const escapedSearch = search?.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const keyword = escapedSearch
      ? { $or: [{ name: { $regex: escapedSearch, $options: "i" } }, { email: { $regex: escapedSearch, $options: "i" } }] }
      : {};

    const users = await User.find(keyword)
      .find({ _id: { $ne: req.user?._id } })
      .select("-password")
      .limit(25);
    res.status(200).json(users);
  } catch (error) {
    next(error);
  }
};
