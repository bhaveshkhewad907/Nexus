import { z } from "zod";

const LOCAL_ORIGIN = "http://localhost:3000";
const optionalTrimmedString = (schema: z.ZodString) =>
  z.preprocess(
    (value) => typeof value === "string" && value.trim() === "" ? undefined : value,
    schema.optional(),
  );

const environmentSchema = z
  .object({
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    PORT: z.coerce.number().int().min(1).max(65_535).default(5_000),
    MONGO_URI: z.string().trim().min(1, "MONGO_URI is required"),
    REDIS_URL: z.string().trim().url("REDIS_URL must be a valid Redis URL").optional(),
    JWT_SECRET: z
      .string()
      .min(32, "JWT_SECRET must contain at least 32 characters"),
    CLIENT_URLS: z.string().trim().optional(),
    CLIENT_URL: z.string().trim().optional(),
    TRUST_PROXY: z.string().trim().optional(),
    ACCESS_TOKEN_TTL_MINUTES: z.coerce.number().int().min(5).max(30).default(15),
    REFRESH_SESSION_TTL_DAYS: z.coerce.number().int().min(1).max(90).default(30),
    HTTP_GENERAL_RATE_LIMIT: z.coerce.number().int().min(1).max(100_000).default(100),
    HTTP_AUTH_RATE_LIMIT: z.coerce.number().int().min(1).max(10_000).default(10),
    HTTP_RATE_WINDOW_SECONDS: z.coerce.number().int().min(1).max(86_400).default(900),
    SOCKET_CONNECTION_RATE_LIMIT: z.coerce.number().int().min(1).max(10_000).default(30),
    SOCKET_CONNECTION_WINDOW_SECONDS: z.coerce.number().int().min(1).max(86_400).default(900),
    SOCKET_JOIN_RATE_LIMIT: z.coerce.number().int().min(1).max(100_000).default(30),
    SOCKET_MESSAGE_RATE_LIMIT: z.coerce.number().int().min(1).max(100_000).default(120),
    SOCKET_EMOJI_RATE_LIMIT: z.coerce.number().int().min(1).max(100_000).default(40),
    SOCKET_TYPING_RATE_LIMIT: z.coerce.number().int().min(1).max(100_000).default(60),
    SOCKET_EVENT_WINDOW_SECONDS: z.coerce.number().int().min(1).max(86_400).default(60),
    GROUP_MAX_MEMBERS: z.coerce.number().int().min(2).max(500).default(100),
    MEDIA_ENABLED: z.string().trim().transform((value) => value === "true").default(false),
    S3_ENDPOINT: z.string().trim().url().optional(),
    S3_REGION: z.string().trim().min(1).default("auto"),
    S3_BUCKET: z.string().trim().min(3).max(63).regex(/^[a-z0-9][a-z0-9.-]+[a-z0-9]$/).optional(),
    S3_ACCESS_KEY_ID: z.string().trim().min(1).optional(),
    S3_SECRET_ACCESS_KEY: z.string().trim().min(8).optional(),
    S3_FORCE_PATH_STYLE: z.string().trim().transform((value) => value === "true").default(false),
    MEDIA_UPLOAD_URL_TTL_SECONDS: z.coerce.number().int().min(60).max(900).default(300),
    MEDIA_DOWNLOAD_URL_TTL_SECONDS: z.coerce.number().int().min(15).max(300).default(60),
    MEDIA_INTENT_TTL_MINUTES: z.coerce.number().int().min(5).max(60).default(15),
    MEDIA_MAX_FILE_BYTES: z.coerce.number().int().min(1024).max(25 * 1024 * 1024).default(10 * 1024 * 1024),
    MEDIA_MAX_ATTACHMENTS_PER_MESSAGE: z.coerce.number().int().min(1).max(10).default(4),
    MEDIA_MAX_MESSAGE_BYTES: z.coerce.number().int().min(1024).max(100 * 1024 * 1024).default(20 * 1024 * 1024),
    MEDIA_MAX_PENDING_BYTES_PER_USER: z.coerce.number().int().min(1024).max(1024 * 1024 * 1024).default(50 * 1024 * 1024),
    MEDIA_MAX_PENDING_BYTES_PER_CHAT: z.coerce.number().int().min(1024).max(5 * 1024 * 1024 * 1024).default(200 * 1024 * 1024),
    MEDIA_INTENT_RATE_LIMIT: z.coerce.number().int().min(1).max(10_000).default(30),
    MEDIA_COMPLETION_RATE_LIMIT: z.coerce.number().int().min(1).max(10_000).default(60),
    CLAMAV_HOST: z.string().trim().min(1).optional(),
    CLAMAV_PORT: z.coerce.number().int().min(1).max(65_535).default(3310),
    CLAMAV_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(120_000).default(30_000),
    MEDIA_SCAN_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
    MEDIA_SCAN_POLL_MS: z.coerce.number().int().min(100).max(5_000).default(500),
    MEDIA_CLEANUP_INTERVAL_SECONDS: z.coerce.number().int().min(30).max(86_400).default(300),
    PUSH_ENABLED: z.string().trim().transform((value) => value === "true").default(false),
    VAPID_PUBLIC_KEY: optionalTrimmedString(z.string().trim().min(40)),
    VAPID_PRIVATE_KEY: optionalTrimmedString(z.string().trim().min(20)),
    VAPID_SUBJECT: optionalTrimmedString(z.string().trim().refine((value) => value.startsWith("mailto:") || value.startsWith("https://"), "VAPID_SUBJECT must be mailto: or HTTPS")),
    NOTIFICATION_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(90),
    NOTIFICATION_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(5),
    NOTIFICATION_POLL_MS: z.coerce.number().int().min(100).max(5_000).default(500),
    METRICS_ENABLED: z.string().trim().transform((value) => value === "true").default(false),
    METRICS_TOKEN: optionalTrimmedString(z.string().trim().min(32)),
    OTEL_SERVICE_NAME: z.string().trim().min(1).max(80).default("nexus-api"),
  })
  .superRefine((value, context) => {
    const configuredOrigins = value.CLIENT_URLS || value.CLIENT_URL;

    if (value.NODE_ENV === "production" && !configuredOrigins) {
      context.addIssue({
        code: "custom",
        path: ["CLIENT_URLS"],
        message: "CLIENT_URLS is required in production",
      });
    }
    if (value.NODE_ENV === "production" && !value.REDIS_URL) {
      context.addIssue({
        code: "custom",
        path: ["REDIS_URL"],
        message: "REDIS_URL is required in production",
      });
    }
    if (value.MEDIA_ENABLED) {
      for (const [field, configured] of [
        ["S3_ENDPOINT", value.S3_ENDPOINT],
        ["S3_BUCKET", value.S3_BUCKET],
        ["S3_ACCESS_KEY_ID", value.S3_ACCESS_KEY_ID],
        ["S3_SECRET_ACCESS_KEY", value.S3_SECRET_ACCESS_KEY],
        ["CLAMAV_HOST", value.CLAMAV_HOST],
        ["REDIS_URL", value.REDIS_URL],
      ] as const) {
        if (!configured) context.addIssue({ code: "custom", path: [field], message: `${field} is required when media is enabled` });
      }
      if (value.MEDIA_MAX_MESSAGE_BYTES < value.MEDIA_MAX_FILE_BYTES) {
        context.addIssue({ code: "custom", path: ["MEDIA_MAX_MESSAGE_BYTES"], message: "MEDIA_MAX_MESSAGE_BYTES cannot be smaller than MEDIA_MAX_FILE_BYTES" });
      }
      if (value.NODE_ENV === "production" && value.S3_ENDPOINT) {
        const endpoint = new URL(value.S3_ENDPOINT);
        if (endpoint.protocol !== "https:" || endpoint.hostname === "localhost" || endpoint.hostname === "127.0.0.1") {
          context.addIssue({ code: "custom", path: ["S3_ENDPOINT"], message: "Production object storage must use a non-local HTTPS endpoint" });
        }
      }
    }
    if (value.PUSH_ENABLED) {
      for (const [field, configured] of [["VAPID_PUBLIC_KEY", value.VAPID_PUBLIC_KEY], ["VAPID_PRIVATE_KEY", value.VAPID_PRIVATE_KEY], ["VAPID_SUBJECT", value.VAPID_SUBJECT], ["REDIS_URL", value.REDIS_URL]] as const) {
        if (!configured) context.addIssue({ code: "custom", path: [field], message: `${field} is required when push is enabled` });
      }
    }
    if (value.METRICS_ENABLED && !value.METRICS_TOKEN) context.addIssue({ code: "custom", path: ["METRICS_TOKEN"], message: "METRICS_TOKEN is required when metrics are enabled" });
  });

export interface Environment {
  nodeEnv: "development" | "test" | "production";
  port: number;
  mongoUri: string;
  redisUrl?: string;
  jwtSecret: string;
  allowedOrigins: string[];
  trustProxy?: string;
  accessTokenTtlMinutes: number;
  refreshSessionTtlDays: number;
  limits: {
    httpGeneral: number;
    httpAuth: number;
    httpWindowMs: number;
    socketConnection: number;
    socketConnectionWindowMs: number;
    socketJoin: number;
    socketMessage: number;
    socketEmoji: number;
    socketTyping: number;
    socketEventWindowMs: number;
  };
  isProduction: boolean;
  groupMaxMembers: number;
  media: {
    enabled: boolean;
    endpoint?: string;
    region: string;
    bucket?: string;
    accessKeyId?: string;
    secretAccessKey?: string;
    forcePathStyle: boolean;
    uploadUrlTtlSeconds: number;
    downloadUrlTtlSeconds: number;
    intentTtlMs: number;
    maxFileBytes: number;
    maxAttachmentsPerMessage: number;
    maxMessageBytes: number;
    maxPendingBytesPerUser: number;
    maxPendingBytesPerChat: number;
    intentRateLimit: number;
    completionRateLimit: number;
    clamavHost?: string;
    clamavPort: number;
    clamavTimeoutMs: number;
    scanMaxAttempts: number;
    scanPollMs: number;
    cleanupIntervalMs: number;
  };
  notifications: { pushEnabled: boolean; vapidPublicKey?: string; vapidPrivateKey?: string; vapidSubject?: string; retentionDays: number; maxAttempts: number; pollMs: number };
  observability: { metricsEnabled: boolean; metricsToken?: string; serviceName: string };
}

let activeEnvironment: Environment | null = null;

const parseOrigins = (rawOrigins: string, production: boolean): string[] => {
  const origins = [...new Set(rawOrigins.split(",").map((origin) => origin.trim()).filter(Boolean))];

  if (origins.length === 0) {
    throw new Error("At least one frontend origin must be configured");
  }

  for (const origin of origins) {
    let url: URL;
    try {
      url = new URL(origin);
    } catch {
      throw new Error(`Invalid frontend origin: ${origin}`);
    }

    if (url.origin !== origin || (url.protocol !== "http:" && url.protocol !== "https:")) {
      throw new Error(`Frontend origins must be exact HTTP(S) origins without paths: ${origin}`);
    }

    if (production && (url.protocol !== "https:" || url.hostname === "localhost" || url.hostname === "127.0.0.1")) {
      throw new Error(`Production frontend origins must use HTTPS and cannot be localhost: ${origin}`);
    }
  }

  return origins;
};

export const loadEnvironment = (source: NodeJS.ProcessEnv = process.env): Environment => {
  const parsed = environmentSchema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "environment"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${details}`);
  }

  const rawOrigins = parsed.data.CLIENT_URLS || parsed.data.CLIENT_URL || LOCAL_ORIGIN;
  const isProduction = parsed.data.NODE_ENV === "production";
  activeEnvironment = {
    nodeEnv: parsed.data.NODE_ENV,
    port: parsed.data.PORT,
    mongoUri: parsed.data.MONGO_URI,
    redisUrl: parsed.data.REDIS_URL,
    jwtSecret: parsed.data.JWT_SECRET,
    allowedOrigins: parseOrigins(rawOrigins, isProduction),
    trustProxy: parsed.data.TRUST_PROXY,
    accessTokenTtlMinutes: parsed.data.ACCESS_TOKEN_TTL_MINUTES,
    refreshSessionTtlDays: parsed.data.REFRESH_SESSION_TTL_DAYS,
    limits: {
      httpGeneral: parsed.data.HTTP_GENERAL_RATE_LIMIT,
      httpAuth: parsed.data.HTTP_AUTH_RATE_LIMIT,
      httpWindowMs: parsed.data.HTTP_RATE_WINDOW_SECONDS * 1_000,
      socketConnection: parsed.data.SOCKET_CONNECTION_RATE_LIMIT,
      socketConnectionWindowMs: parsed.data.SOCKET_CONNECTION_WINDOW_SECONDS * 1_000,
      socketJoin: parsed.data.SOCKET_JOIN_RATE_LIMIT,
      socketMessage: parsed.data.SOCKET_MESSAGE_RATE_LIMIT,
      socketEmoji: parsed.data.SOCKET_EMOJI_RATE_LIMIT,
      socketTyping: parsed.data.SOCKET_TYPING_RATE_LIMIT,
      socketEventWindowMs: parsed.data.SOCKET_EVENT_WINDOW_SECONDS * 1_000,
    },
    isProduction,
    groupMaxMembers: parsed.data.GROUP_MAX_MEMBERS,
    media: {
      enabled: parsed.data.MEDIA_ENABLED,
      endpoint: parsed.data.S3_ENDPOINT,
      region: parsed.data.S3_REGION,
      bucket: parsed.data.S3_BUCKET,
      accessKeyId: parsed.data.S3_ACCESS_KEY_ID,
      secretAccessKey: parsed.data.S3_SECRET_ACCESS_KEY,
      forcePathStyle: parsed.data.S3_FORCE_PATH_STYLE,
      uploadUrlTtlSeconds: parsed.data.MEDIA_UPLOAD_URL_TTL_SECONDS,
      downloadUrlTtlSeconds: parsed.data.MEDIA_DOWNLOAD_URL_TTL_SECONDS,
      intentTtlMs: parsed.data.MEDIA_INTENT_TTL_MINUTES * 60_000,
      maxFileBytes: parsed.data.MEDIA_MAX_FILE_BYTES,
      maxAttachmentsPerMessage: parsed.data.MEDIA_MAX_ATTACHMENTS_PER_MESSAGE,
      maxMessageBytes: parsed.data.MEDIA_MAX_MESSAGE_BYTES,
      maxPendingBytesPerUser: parsed.data.MEDIA_MAX_PENDING_BYTES_PER_USER,
      maxPendingBytesPerChat: parsed.data.MEDIA_MAX_PENDING_BYTES_PER_CHAT,
      intentRateLimit: parsed.data.MEDIA_INTENT_RATE_LIMIT,
      completionRateLimit: parsed.data.MEDIA_COMPLETION_RATE_LIMIT,
      clamavHost: parsed.data.CLAMAV_HOST,
      clamavPort: parsed.data.CLAMAV_PORT,
      clamavTimeoutMs: parsed.data.CLAMAV_TIMEOUT_MS,
      scanMaxAttempts: parsed.data.MEDIA_SCAN_MAX_ATTEMPTS,
      scanPollMs: parsed.data.MEDIA_SCAN_POLL_MS,
      cleanupIntervalMs: parsed.data.MEDIA_CLEANUP_INTERVAL_SECONDS * 1_000,
    },
    notifications: { pushEnabled: parsed.data.PUSH_ENABLED, vapidPublicKey: parsed.data.VAPID_PUBLIC_KEY, vapidPrivateKey: parsed.data.VAPID_PRIVATE_KEY, vapidSubject: parsed.data.VAPID_SUBJECT, retentionDays: parsed.data.NOTIFICATION_RETENTION_DAYS, maxAttempts: parsed.data.NOTIFICATION_MAX_ATTEMPTS, pollMs: parsed.data.NOTIFICATION_POLL_MS },
    observability: { metricsEnabled: parsed.data.METRICS_ENABLED, metricsToken: parsed.data.METRICS_TOKEN, serviceName: parsed.data.OTEL_SERVICE_NAME },
  };

  return activeEnvironment;
};

export const getEnvironment = (): Environment => {
  if (!activeEnvironment) {
    throw new Error("Environment has not been initialized");
  }
  return activeEnvironment;
};

export const setEnvironmentForTests = (environment: Environment | null): void => {
  activeEnvironment = environment;
};
