import { Channel, invoke } from "@tauri-apps/api/core";

import type {
  AppSettings,
  ChatMessage,
  ReasoningEffort,
  SearchResult,
  Session,
  StreamEvent,
} from "../types";

export function getSessions(): Promise<Session[]> {
  return invoke("get_sessions");
}

export function createSession(options?: {
  model?: string;
  reasoningEffort?: ReasoningEffort;
  webSearchEnabled?: boolean;
  systemPrompt?: string;
}): Promise<Session> {
  return invoke("create_session", {
    model: options?.model,
    reasoningEffort: options?.reasoningEffort,
    webSearchEnabled: options?.webSearchEnabled,
    systemPrompt: options?.systemPrompt,
  });
}

export function deleteSession(sessionId: string): Promise<void> {
  return invoke("delete_session", { sessionId });
}

export function renameSession(sessionId: string, title: string): Promise<Session> {
  return invoke("rename_session", { sessionId, title });
}

export function updateSessionConfig(
  sessionId: string,
  patch: {
    model?: string;
    reasoningEffort?: ReasoningEffort;
    webSearchEnabled?: boolean;
  },
): Promise<Session> {
  return invoke("update_session_config", {
    sessionId,
    model: patch.model,
    reasoningEffort: patch.reasoningEffort,
    webSearchEnabled: patch.webSearchEnabled,
  });
}

export function getMessages(sessionId: string): Promise<ChatMessage[]> {
  return invoke("get_messages", { sessionId });
}

export function search(query: string): Promise<SearchResult[]> {
  return invoke("search", { query });
}

export function summarizeTitle(sessionId: string, language: string): Promise<Session> {
  return invoke("summarize_title", { sessionId, language });
}

export function sendMessage(
  sessionId: string,
  text: string,
  language: string,
  onEvent: (event: StreamEvent) => void,
): Promise<void> {
  const channel = new Channel<StreamEvent>();
  channel.onmessage = onEvent;
  return invoke("send_message", {
    sessionId,
    text,
    language,
    onEvent: channel,
  });
}

/** Edits a user message, discards everything after it, and re-requests the AI.
 * Streams the new reply back through the same event channel as `sendMessage`. */
export function editMessage(
  messageId: string,
  text: string,
  language: string,
  onEvent: (event: StreamEvent) => void,
): Promise<void> {
  const channel = new Channel<StreamEvent>();
  channel.onmessage = onEvent;
  return invoke("edit_message", {
    messageId,
    text,
    language,
    onEvent: channel,
  });
}

export function stopGeneration(sessionId: string): Promise<boolean> {
  return invoke("stop_generation", { sessionId });
}

export function getSettings(): Promise<AppSettings> {
  return invoke("get_settings");
}

export function getSystemLocale(): Promise<string | null> {
  return invoke("get_system_locale");
}

export function setSetting(key: string, value: string): Promise<void> {
  return invoke("set_setting", { key, value });
}

export function getApiKeyStatus(): Promise<boolean> {
  return invoke("get_api_key_status");
}

export function setApiKey(key: string): Promise<void> {
  return invoke("set_api_key", { key });
}

export function clearApiKey(): Promise<void> {
  return invoke("clear_api_key");
}

export function toggleMainWindow(): Promise<void> {
  return invoke("toggle_main_window");
}

export function setPetEnabled(enabled: boolean): Promise<void> {
  return invoke("set_pet_enabled", { enabled });
}

export function setPetHitRegion(
  width: number,
  height: number,
  alphaMask: Uint8Array,
): Promise<void> {
  return invoke("set_pet_hit_region", { width, height, alphaMask });
}

export function quitApp(): Promise<void> {
  return invoke("quit_app");
}
