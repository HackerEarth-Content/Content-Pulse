import { createContext, useCallback, useContext, useEffect, useState } from "react";
import type { ReactNode } from "react";

export type Theme = "light" | "dark";
const KEY = "contentops-theme";

/** The theme index.html applied before first paint (stored choice, else OS). */
function initial(): Theme {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "light" || attr === "dark") return attr;
  const stored = localStorage.getItem(KEY);
  if (stored === "light" || stored === "dark") return stored;
  return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

const Ctx = createContext<[Theme, () => void]>(["light", () => undefined]);

/** One theme for the whole app (Login and the shell can't disagree). */
export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(initial);
  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    localStorage.setItem(KEY, theme);
  }, [theme]);
  const toggle = useCallback(() => setTheme((t) => (t === "light" ? "dark" : "light")), []);
  return <Ctx.Provider value={[theme, toggle]}>{children}</Ctx.Provider>;
}

/** `[theme, toggle]` from the nearest ThemeProvider. */
export const useTheme = (): [Theme, () => void] => useContext(Ctx);
