export default async function globalTeardown(): Promise<void> {
  await fetch("http://127.0.0.1:5001/__e2e/shutdown", { method: "POST" }).catch(() => undefined);
}
