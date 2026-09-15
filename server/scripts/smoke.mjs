import { randomUUID } from "node:crypto";
import { io } from "socket.io-client";

const required = (name) => { const value = process.env[name]?.trim(); if (!value) throw new Error(`${name} is required`); return value; };
if (!new Set(["local", "staging"]).has(process.env.SMOKE_ENVIRONMENT)) throw new Error("SMOKE_ENVIRONMENT must be local or staging; production is blocked");
if (process.env.SMOKE_ALLOW_WRITES !== "DEDICATED_ACCOUNTS_ONLY") throw new Error("Set SMOKE_ALLOW_WRITES=DEDICATED_ACCOUNTS_ONLY after provisioning isolated smoke accounts");

const apiA = required("SMOKE_API_ORIGIN_A").replace(/\/$/, "");
const apiB = (process.env.SMOKE_API_ORIGIN_B || apiA).replace(/\/$/, "");
const socketA = (process.env.SMOKE_SOCKET_ORIGIN_A || apiA).replace(/\/$/, "");
const socketB = (process.env.SMOKE_SOCKET_ORIGIN_B || apiB).replace(/\/$/, "");
const timeoutMs = Number(process.env.SMOKE_TIMEOUT_MS || 20_000);

class Session {
  cookies = new Map(); csrf = "";
  cookieHeader() { return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; "); }
  async request(origin, path, options = {}) {
    const headers = { "x-request-id": `smoke-${randomUUID()}`, ...options.headers };
    if (this.cookies.size) headers.cookie = this.cookieHeader();
    if (options.body !== undefined) { headers["content-type"] = "application/json"; headers["x-csrf-token"] = this.csrf; }
    const response = await fetch(`${origin}${path}`, { ...options, headers, body: options.body === undefined ? undefined : JSON.stringify(options.body), signal: AbortSignal.timeout(timeoutMs) });
    const setCookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [response.headers.get("set-cookie")].filter(Boolean);
    for (const line of setCookies.flatMap((value) => value.split(/,(?=\s*[^;,=]+=[^;,]+)/))) { const [pair] = line.trim().split(";"); const separator = pair.indexOf("="); if (separator > 0) this.cookies.set(pair.slice(0, separator), pair.slice(separator + 1)); }
    const text = await response.text(); const payload = text ? JSON.parse(text) : undefined;
    if (!response.ok) throw new Error(`${options.method || "GET"} ${path} failed with ${response.status}: ${payload?.error?.code || "UNKNOWN"}`);
    return payload;
  }
  async login(origin, email, password) { const bootstrap = await this.request(origin, "/api/user/csrf"); this.csrf = bootstrap.csrfToken; const result = await this.request(origin, "/api/user/login", { method: "POST", body: { email, password } }); this.csrf = result.csrfToken; return result.user; }
}

const waitForEvent = (socket, event) => new Promise((resolve, reject) => {
  const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${event}`)), timeoutMs);
  socket.once(event, (payload) => { clearTimeout(timer); resolve(payload); });
});
const connect = (origin, session) => new Promise((resolve, reject) => {
  const socket = io(origin, { transports: ["websocket"], extraHeaders: { Cookie: session.cookieHeader() }, timeout: timeoutMs, reconnection: false });
  socket.once("connect", () => resolve(socket)); socket.once("connect_error", reject);
});

const main = async () => {
  for (const origin of new Set([apiA, apiB])) { const live = await fetch(`${origin}/live`, { signal: AbortSignal.timeout(timeoutMs) }); const ready = await fetch(`${origin}/ready`, { signal: AbortSignal.timeout(timeoutMs) }); if (!live.ok || !ready.ok) throw new Error(`Health check failed for ${origin}: live=${live.status}, ready=${ready.status}`); }
  const senderSession = new Session(); const recipientSession = new Session();
  const sender = await senderSession.login(apiA, required("SMOKE_ACCOUNT_A_EMAIL"), required("SMOKE_ACCOUNT_A_PASSWORD"));
  const recipient = await recipientSession.login(apiB, required("SMOKE_ACCOUNT_B_EMAIL"), required("SMOKE_ACCOUNT_B_PASSWORD"));
  if (sender._id === recipient._id) throw new Error("Smoke accounts must be distinct");
  const senderSocket = await connect(socketA, senderSession); const recipientSocket = await connect(socketB, recipientSession);
  try {
    const chat = await senderSession.request(apiA, "/api/chat", { method: "POST", body: { userId: recipient._id } });
    const message = await senderSession.request(apiA, "/api/message", { method: "POST", body: { chatId: chat._id, clientMessageId: randomUUID(), content: `Nexus staging smoke ${new Date().toISOString()}`, attachments: [] } });
    const received = waitForEvent(recipientSocket, "message received");
    await new Promise((resolve, reject) => senderSocket.emit("new message", { messageId: message._id, chatId: chat._id }, (result) => result?.ok ? resolve() : reject(new Error(result?.error?.code || "Socket publish failed"))));
    const event = await received; if (event.messageId !== message._id) throw new Error("Realtime smoke event did not match the persisted message");
    console.log(JSON.stringify({ status: "passed", checkedInstances: new Set([apiA, apiB]).size, crossInstance: socketA !== socketB }));
  } finally { senderSocket.disconnect(); recipientSocket.disconnect(); }
};

main().catch((error) => { console.error(JSON.stringify({ status: "failed", error: error instanceof Error ? error.message : "Unknown error" })); process.exitCode = 1; });
