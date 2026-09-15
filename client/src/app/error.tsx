"use client";

import { useEffect } from "react";
import { Button } from "@/components/ui/button";

export default function GlobalError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    // Only the digest is safe to expose to client diagnostics; never log request data.
    if (error.digest) console.error(`[UI] Render failure ${error.digest}`);
  }, [error]);

  return (
    <main className="flex min-h-screen items-center justify-center bg-zinc-50 p-6 dark:bg-zinc-950">
      <div role="alert" className="max-w-md rounded-2xl border bg-white p-6 text-center shadow-sm dark:bg-zinc-900">
        <h1 className="text-xl font-semibold">Nexus hit an unexpected problem</h1>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-300">Your account data is safe. Try restoring this screen.</p>
        <Button className="mt-5" onClick={reset}>Try again</Button>
      </div>
    </main>
  );
}
