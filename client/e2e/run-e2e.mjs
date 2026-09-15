import { spawn } from "node:child_process";
import { once } from "node:events";
import path from "node:path";
import { fileURLToPath } from "node:url";

const clientRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const serverRoot = path.resolve(clientRoot, "../server");
const node = process.execPath;

const start = (args, cwd, env = {}) => spawn(node, args, {
  cwd,
  env: { ...process.env, ...env },
  stdio: "inherit",
  windowsHide: true,
});

const waitForHttp = async (url, processHandle) => {
  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    if (processHandle.exitCode !== null) throw new Error(`E2E service exited before ${url} was ready`);
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // The service is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${url}`);
};

const stop = async (processHandle) => {
  if (processHandle.exitCode !== null) return;
  processHandle.kill("SIGTERM");
  await Promise.race([
    once(processHandle, "exit"),
    new Promise((resolve) => setTimeout(resolve, 5_000)),
  ]);
  if (processHandle.exitCode === null) processHandle.kill("SIGKILL");
};

const backend = start(["node_modules/tsx/dist/cli.mjs", "tests/e2eServer.ts"], serverRoot);
const frontend = start(["node_modules/next/dist/bin/next", "dev", "--port", "3000"], clientRoot, {
  NEXT_PUBLIC_API_URL: "http://localhost:5001/api",
  NEXT_PUBLIC_SOCKET_URL: "http://localhost:5001",
});

let exitCode = 1;
try {
  await Promise.all([
    waitForHttp("http://127.0.0.1:5001/ready", backend),
    waitForHttp("http://localhost:3000", frontend),
  ]);
  const playwright = start(["node_modules/@playwright/test/cli.js", "test", ...process.argv.slice(2)], clientRoot, {
    NEXUS_E2E_EXTERNAL_SERVERS: "1",
  });
  const [code] = await once(playwright, "exit");
  exitCode = typeof code === "number" ? code : 1;
} finally {
  await Promise.all([stop(backend), stop(frontend)]);
}

process.exitCode = exitCode;
