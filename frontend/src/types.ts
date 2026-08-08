export type ReasoningEffort = "none" | "low" | "high" | "max";

export const MODEL_OPTIONS = ["deepseek-v4-flash"] as const;
export const REASONING_EFFORTS: readonly ReasoningEffort[] = [
  "none",
  "low",
  "high",
  "max",
];

export interface Session {
  id: string;
  title: string;
  web_search_enabled: boolean;
  model: string;
  reasoning_effort: ReasoningEffort;
  /** The system prompt frozen at creation time, with variables already
   * substituted. Empty when no system prompt was configured. */
  system_prompt: string;
  created_at: number;
  updated_at: number;
  /** Epoch ms of the user's most recent message. Falls back to `created_at`
   * for sessions that have no user messages yet. */
  last_user_message_at: number;
}

export interface ChatMessage {
  id: string;
  session_id: string;
  role: "user" | "assistant";
  content: string;
  reasoning: string;
  search_items?: unknown[];
  status: "streaming" | "done" | "error";
  error?: string;
  seq: number;
  created_at: number;
}

export interface SearchResult {
  session_id: string;
  session_title: string;
  message_id: string | null;
  kind: "title" | "message";
  snippet: string;
  updated_at: number;
}

export type ThemePreference = "system" | "light" | "dark";
export type BackgroundPreset = "none" | "aurora" | "dusk" | "ocean" | "mono";
export type CollapseReasoningMode =
  | "always_collapsed"
  | "collapsed_after_done"
  | "always_expanded";

export const THEME_PREFERENCES: readonly ThemePreference[] = ["system", "light", "dark"];
export const BACKGROUND_PRESETS: readonly BackgroundPreset[] = [
  "none",
  "aurora",
  "dusk",
  "ocean",
  "mono",
];
export const BACKGROUND_BLUR_MAX = 40;
export const COLLAPSE_REASONING_MODES: readonly CollapseReasoningMode[] = [
  "always_collapsed",
  "collapsed_after_done",
  "always_expanded",
];
export const FONT_SCALE_MIN = 80;
export const FONT_SCALE_MAX = 150;
export const FONT_SCALE_STEP = 5;
export const PET_SCALE_MIN = 50;
export const PET_SCALE_MAX = 150;
export const PET_SCALE_STEP = 5;

export interface AppSettings {
  language: "auto" | "zh-CN" | "en";
  model: string;
  collapse_reasoning: CollapseReasoningMode;
  pet_x: number | null;
  pet_y: number | null;
  /** Whether the desktop pet window is shown. Off by default. */
  pet_enabled: boolean;
  /** Percentage scale of the pet window, 100 = the base 180px size. */
  pet_scale: number;
  theme: ThemePreference;
  background_preset: BackgroundPreset;
  background_opacity: number;
  background_blur: number;
  /** Base URL of the DeepSeek Responses API, without the `/responses`
   * suffix. Empty means the built-in default (`https://api.deepseek.com`). */
  api_base_url: string;
  /** Template for the system prompt injected into new sessions. May contain
   * `$model` and `$date` placeholders. Empty means no system prompt. */
  system_prompt: string;
  /** CSS `font-family` value applied to the whole UI. Empty falls back to the
   * built-in system font stack. */
  font_family: string;
  /** Percentage scale applied to every font-size token. */
  font_scale: number;
}

export type StreamEvent =
  | { type: "message_started"; message: ChatMessage }
  | { type: "reasoning_delta"; message_id: string; delta: string }
  | { type: "text_delta"; message_id: string; delta: string }
  | { type: "search_status"; status: string }
  | { type: "done"; message: ChatMessage }
  | { type: "error"; message_id: string; message: string }
  | { type: "session_updated"; session: Session }
  | { type: "messages_truncated"; after_message_id: string };
