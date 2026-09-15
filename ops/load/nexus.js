import http from "k6/http";
import ws from "k6/ws";
import { check, sleep } from "k6";
import encoding from "k6/encoding";

if (!["local", "staging"].includes(__ENV.LOAD_ENVIRONMENT) || __ENV.LOAD_ALLOW_WRITES !== "DEDICATED_ACCOUNTS_ONLY") throw new Error("Load tests are blocked unless LOAD_ENVIRONMENT is local/staging and dedicated-account writes are explicitly enabled");
const origin = (__ENV.TARGET_ORIGIN || "http://127.0.0.1:5000").replace(/\/$/, "");
const socketOrigin = (__ENV.SOCKET_ORIGIN || origin).replace(/^http/, "ws");
const scenario = __ENV.SCENARIO || "direct-message";
const chatId = __ENV.CHAT_ID;
if (!chatId) throw new Error("CHAT_ID for a dedicated load-test conversation is required");

export const options = {
  vus: Number(__ENV.VUS || 5), duration: __ENV.DURATION || "30s",
  thresholds: { http_req_failed: [__ENV.MAX_ERROR_RATE || "rate<0.05"], http_req_duration: [__ENV.P95_THRESHOLD || "p(95)<1000"] },
};

const login = () => {
  const csrf = http.get(`${origin}/api/user/csrf`).json("csrfToken");
  const response = http.post(`${origin}/api/user/login`, JSON.stringify({ email: __ENV.LOAD_ACCOUNT_EMAIL, password: __ENV.LOAD_ACCOUNT_PASSWORD }), { headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf } });
  check(response, { "login succeeded": (result) => result.status === 200 });
  return response.json("csrfToken");
};
const cookieHeader = () => Object.entries(http.cookieJar().cookiesForURL(origin)).map(([name, values]) => `${name}=${values[0]}`).join("; ");

export default function () {
  const csrf = login(); const headers = { "Content-Type": "application/json", "X-CSRF-Token": csrf };
  if (scenario === "attachment-intent") {
    const body = { chatId, clientUploadId: `${__VU}-${__ITER}-${Date.now()}`.slice(0, 36), fileName: "load-test.bin", contentType: "application/pdf", size: 1024, checksum: encoding.b64encode(new Uint8Array(32)) };
    const response = http.post(`${origin}/api/media/intents`, JSON.stringify(body), { headers }); check(response, { "attachment intent accepted": (result) => [200, 201].includes(result.status) }); sleep(1); return;
  }
  const message = http.post(`${origin}/api/message`, JSON.stringify({ chatId, clientMessageId: `${__VU}-${__ITER}-${Date.now()}`, content: "Nexus non-production load probe", attachments: [] }), { headers });
  check(message, { "message persisted": (result) => [200, 201].includes(result.status) });
  const messageId = message.json("_id");
  const response = ws.connect(`${socketOrigin}/socket.io/?EIO=4&transport=websocket`, { headers: { Cookie: cookieHeader(), Origin: __ENV.CLIENT_ORIGIN || "http://localhost:3000" } }, (socket) => {
    socket.on("message", (data) => { if (String(data).startsWith("0")) socket.send("40"); else if (String(data).startsWith("40")) { socket.send(`42["typing:start","${chatId}"]`); if (messageId) socket.send(`42["new message",${JSON.stringify({ messageId, chatId })}]`); socket.setTimeout(() => socket.close(), Number(__ENV.SOCKET_HOLD_MS || 500)); } });
  });
  check(response, { "socket handshake completed": (result) => result?.status === 101 }); sleep(Number(__ENV.ITERATION_SLEEP_SECONDS || 1));
}
