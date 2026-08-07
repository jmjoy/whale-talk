/**
 * Applies the font-family and font-scale settings to the document root.
 *
 * `--font-sans` is overridden inline only when a custom family is set;
 * otherwise it falls back to `--font-sans-default` from tokens.css. The scale
 * is a unitless multiplier consumed by every `--font-*` size token.
 */
export function applyFont(fontFamily: string, fontScale: number): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (fontFamily.trim()) {
    root.style.setProperty("--font-sans", fontFamily);
  } else {
    root.style.removeProperty("--font-sans");
  }
  const factor = Number.isFinite(fontScale) && fontScale > 0 ? fontScale / 100 : 1;
  root.style.setProperty("--font-scale-factor", String(factor));
}
