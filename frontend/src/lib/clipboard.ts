import { writeText } from "@tauri-apps/plugin-clipboard-manager";

/**
 * Copies text to the system clipboard.
 *
 * The Tauri plugin is tried first because `navigator.clipboard` on WebKitGTK is
 * gated behind secure-context and user-gesture rules that do not always hold
 * inside the webview. The web API is only a fallback (and is what runs in
 * tests, where the Tauri IPC bridge is absent).
 */
export async function copyText(text: string): Promise<void> {
  try {
    await writeText(text);
    return;
  } catch (pluginError) {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    throw pluginError;
  }
}
