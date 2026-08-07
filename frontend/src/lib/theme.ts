export type ThemePreference = "system" | "light" | "dark";
export type ResolvedTheme = "light" | "dark";

export const THEME_PREFERENCES: readonly ThemePreference[] = ["system", "light", "dark"];

const DARK_QUERY = "(prefers-color-scheme: dark)";

/**
 * Maps a stored preference plus the current system state to a concrete theme.
 * Unknown preferences fall back to "system" behaviour.
 */
export function resolveTheme(preference: string, systemPrefersDark: boolean): ResolvedTheme {
  if (preference === "dark") return "dark";
  if (preference === "light") return "light";
  return systemPrefersDark ? "dark" : "light";
}

/**
 * Reads the system colour-scheme preference.
 *
 * On WebKitGTK this depends on the GTK theme being reported to the webview and
 * may stay `false` even in a dark desktop session, which is why the settings
 * page also exposes explicit light/dark options. Detection failures degrade to
 * light instead of throwing.
 */
export function systemPrefersDark(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  try {
    return window.matchMedia(DARK_QUERY).matches;
  } catch {
    return false;
  }
}

export function applyTheme(theme: ResolvedTheme): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme;
}

/** Subscribes to system colour-scheme changes. Returns an unsubscribe function. */
export function subscribeSystemTheme(listener: (prefersDark: boolean) => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  let query: MediaQueryList;
  try {
    query = window.matchMedia(DARK_QUERY);
  } catch {
    return () => {};
  }
  const handler = (event: MediaQueryListEvent) => listener(event.matches);
  if (typeof query.addEventListener === "function") {
    query.addEventListener("change", handler);
    return () => query.removeEventListener("change", handler);
  }
  // Older WebKit builds only expose the deprecated listener API.
  query.addListener(handler);
  return () => query.removeListener(handler);
}
