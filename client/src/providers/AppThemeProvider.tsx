"use client";

import * as React from "react";

type Theme = "light" | "dark";
type ThemeContextValue = { resolvedTheme: Theme; setTheme: (theme: Theme) => void };

const ThemeContext = React.createContext<ThemeContextValue | null>(null);

export default function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [resolvedTheme, setResolvedTheme] = React.useState<Theme>("dark");

  React.useEffect(() => {
    const saved = window.localStorage.getItem("nexus-theme");
    const initial: Theme = saved === "light" || saved === "dark"
      ? saved
      : window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    document.documentElement.classList.toggle("dark", initial === "dark");
    setResolvedTheme(initial);
  }, []);

  const setTheme = React.useCallback((theme: Theme) => {
    window.localStorage.setItem("nexus-theme", theme);
    document.documentElement.classList.toggle("dark", theme === "dark");
    setResolvedTheme(theme);
  }, []);

  return <ThemeContext.Provider value={{ resolvedTheme, setTheme }}>{children}</ThemeContext.Provider>;
}

export function useAppTheme() {
  const value = React.useContext(ThemeContext);
  if (!value) throw new Error("useAppTheme must be used within ThemeProvider");
  return value;
}
