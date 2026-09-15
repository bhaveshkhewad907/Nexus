import { Request, Response, NextFunction } from "express";
import { User, IUser } from "../models/userModel";
import { ACCESS_COOKIE, getRequestCookie } from "../lib/cookies";
import { sendApiError } from "../lib/apiError";
import { verifyAccessToken } from "../services/sessionService";

// We extend the Express Request type to include our user object
export interface AuthRequest extends Request {
  user?: IUser;
  sessionId?: string;
}

export const protect = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction,
): Promise<void> => {
  const token = getRequestCookie(req, ACCESS_COOKIE);
  if (!token) {
    sendApiError(res, 401, "AUTH_REQUIRED", "Authentication is required");
    return;
  }

  const claims = await verifyAccessToken(token);
  if (!claims) {
    sendApiError(res, 401, "SESSION_EXPIRED", "Your session has expired");
    return;
  }

  const user = await User.findById(claims.sub).select("-password");
  if (!user) {
    sendApiError(res, 401, "SESSION_INVALID", "Your session is no longer valid");
    return;
  }

  req.user = user;
  req.sessionId = claims.sid;
  next();
};
