"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { useEffect } from "react";

export default function QueryProvider({
  children,
}: {
  children: React.ReactNode;
}) {
  // We use useState to ensure the QueryClient is only created once per user session
  const [queryClient] = useState(() => new QueryClient());

  useEffect(() => {
    // Phase 1 migration: remove the exact legacy payload that contained the
    // former long-lived JWT. No other application/browser storage is touched.
    localStorage.removeItem("userInfo");
  }, []);

  return (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}
