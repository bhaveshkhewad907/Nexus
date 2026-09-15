import { createHash, randomBytes, randomUUID, timingSafeEqual } from "crypto";
import jwt, { JwtPayload } from "jsonwebtoken";
import { Types } from "mongoose";
import { getEnvironment } from "../config/environment";
import { Session } from "../models/sessionModel";

interface AccessClaims extends JwtPayload {
  sub: string;
  sid: string;
  family: string;
  type: "access";
}

export interface CreatedSession {
  accessToken: string;
  refreshToken: string;
  sessionId: string;
}

export type RefreshResult =
  | { ok: true; accessToken: string; refreshToken: string; userId: string; sessionId: string }
  | { ok: false; reason: "invalid" | "expired" | "revoked" | "reused" };

const hashToken = (token: string): string => createHash("sha256").update(token).digest("hex");

const safeHashEqual = (first: string, second: string): boolean => {
  const left = Buffer.from(first, "hex");
  const right = Buffer.from(second, "hex");
  return left.length === right.length && timingSafeEqual(left, right);
};

const signAccessToken = (userId: string, sessionId: string, familyId: string): string => {
  const environment = getEnvironment();
  return jwt.sign(
    { sid: sessionId, family: familyId, type: "access" },
    environment.jwtSecret,
    {
      subject: userId,
      expiresIn: `${environment.accessTokenTtlMinutes}m`,
      issuer: "nexus-api",
      audience: "nexus-web",
      jwtid: randomUUID(),
      algorithm: "HS256",
    },
  );
};

const createOpaqueRefreshToken = (sessionId: string): string =>
  `${sessionId}.${randomBytes(48).toString("base64url")}`;

const parseRefreshToken = (token: string): { sessionId: string } | null => {
  const [sessionId, secret, ...rest] = token.split(".");
  if (rest.length > 0 || !Types.ObjectId.isValid(sessionId) || !/^[A-Za-z0-9_-]{64}$/.test(secret ?? "")) {
    return null;
  }
  return { sessionId };
};

export const createSession = async (userId: string, deviceId?: string): Promise<CreatedSession> => {
  const environment = getEnvironment();
  const sessionId = new Types.ObjectId();
  const familyId = randomUUID();
  const refreshToken = createOpaqueRefreshToken(sessionId.toString());
  const expiresAt = new Date(Date.now() + environment.refreshSessionTtlDays * 86_400_000);

  await Session.create({
    _id: sessionId,
    user: userId,
    refreshTokenHash: hashToken(refreshToken),
    familyId,
    deviceId: deviceId ?? randomUUID(),
    expiresAt,
    lastRotatedAt: new Date(),
  });

  return {
    sessionId: sessionId.toString(),
    refreshToken,
    accessToken: signAccessToken(userId, sessionId.toString(), familyId),
  };
};

export const verifyAccessToken = async (token: string): Promise<AccessClaims | null> => {
  try {
    const environment = getEnvironment();
    const decoded = jwt.verify(token, environment.jwtSecret, {
      algorithms: ["HS256"],
      issuer: "nexus-api",
      audience: "nexus-web",
    });
    if (
      typeof decoded === "string" ||
      decoded.type !== "access" ||
      typeof decoded.sub !== "string" ||
      typeof decoded.sid !== "string" ||
      typeof decoded.family !== "string" ||
      !Types.ObjectId.isValid(decoded.sub) ||
      !Types.ObjectId.isValid(decoded.sid)
    ) {
      return null;
    }

    const activeSession = await Session.exists({
      _id: decoded.sid,
      user: decoded.sub,
      familyId: decoded.family,
      revokedAt: { $exists: false },
      expiresAt: { $gt: new Date() },
    });
    return activeSession ? (decoded as AccessClaims) : null;
  } catch {
    return null;
  }
};

export const rotateRefreshToken = async (refreshToken: string): Promise<RefreshResult> => {
  const parsed = parseRefreshToken(refreshToken);
  if (!parsed) return { ok: false, reason: "invalid" };

  const session = await Session.findById(parsed.sessionId).select("+refreshTokenHash");
  if (!session) return { ok: false, reason: "invalid" };
  if (session.revokedAt) return { ok: false, reason: "revoked" };
  if (session.expiresAt.getTime() <= Date.now()) return { ok: false, reason: "expired" };

  const presentedHash = hashToken(refreshToken);
  if (!safeHashEqual(presentedHash, session.refreshTokenHash)) {
    await Session.updateMany(
      { user: session.user, familyId: session.familyId, revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date(), revokeReason: "refresh_token_reuse" } },
    );
    return { ok: false, reason: "reused" };
  }

  const nextRefreshToken = createOpaqueRefreshToken(session._id.toString());
  const nextHash = hashToken(nextRefreshToken);
  const rotated = await Session.updateOne(
    {
      _id: session._id,
      refreshTokenHash: presentedHash,
      revokedAt: { $exists: false },
      expiresAt: { $gt: new Date() },
    },
    { $set: { refreshTokenHash: nextHash, lastRotatedAt: new Date() } },
  );

  if (rotated.modifiedCount !== 1) {
    await Session.updateMany(
      { user: session.user, familyId: session.familyId, revokedAt: { $exists: false } },
      { $set: { revokedAt: new Date(), revokeReason: "concurrent_refresh_reuse" } },
    );
    return { ok: false, reason: "reused" };
  }

  const userId = session.user.toString();
  return {
    ok: true,
    userId,
    sessionId: session._id.toString(),
    refreshToken: nextRefreshToken,
    accessToken: signAccessToken(userId, session._id.toString(), session.familyId),
  };
};

export const revokeSessionFromRefreshToken = async (refreshToken?: string): Promise<void> => {
  if (!refreshToken) return;
  const parsed = parseRefreshToken(refreshToken);
  if (!parsed) return;
  const session = await Session.findById(parsed.sessionId).select("+refreshTokenHash");
  if (!session || !safeHashEqual(hashToken(refreshToken), session.refreshTokenHash)) return;
  await Session.updateOne(
    {
      _id: parsed.sessionId,
      refreshTokenHash: session.refreshTokenHash,
      revokedAt: { $exists: false },
    },
    { $set: { revokedAt: new Date(), revokeReason: "logout" } },
  );
};
