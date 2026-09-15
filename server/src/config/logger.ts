type LogLevel = "info" | "warn" | "error";
type SafeMetadata = Record<string, string | number | boolean | null | undefined>;

const write = (level: LogLevel, event: string, metadata: SafeMetadata = {}): void => {
  const entry = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    event,
    ...metadata,
  });

  if (level === "error") {
    console.error(entry);
  } else if (level === "warn") {
    console.warn(entry);
  } else {
    console.log(entry);
  }
};

// Callers must pass allowlisted metadata only. Bodies, query strings, headers,
// cookies, tokens, email addresses, and message content are intentionally absent.
export const logger = {
  info: (event: string, metadata?: SafeMetadata) => write("info", event, metadata),
  warn: (event: string, metadata?: SafeMetadata) => write("warn", event, metadata),
  error: (event: string, metadata?: SafeMetadata) => write("error", event, metadata),
};
