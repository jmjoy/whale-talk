import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import i18n, { resolveLanguage, setSystemLocale } from "../i18n";
import * as api from "../lib/api";
import { applyFont } from "../lib/font";
import { renderSystemPrompt } from "../lib/systemPrompt";
import {
  applyTheme,
  resolveTheme,
  subscribeSystemTheme,
  systemPrefersDark,
  type ResolvedTheme,
} from "../lib/theme";
import type {
  AppSettings,
  ChatMessage,
  ReasoningEffort,
  SearchResult,
  Session,
  StreamEvent,
} from "../types";

const DEFAULT_SETTINGS: AppSettings = {
  language: "auto",
  model: "deepseek-v4-flash",
  collapse_reasoning: "collapsed_after_done",
  pet_x: null,
  pet_y: null,
  pet_enabled: false,
  pet_scale: 100,
  theme: "system",
  background_preset: "aurora",
  background_opacity: 35,
  background_blur: 12,
  api_base_url: "",
  system_prompt: "",
  font_family: "",
  font_scale: 100,
};

const NUMERIC_SETTINGS: ReadonlySet<keyof AppSettings> = new Set([
  "background_opacity",
  "background_blur",
  "font_scale",
  "pet_scale",
]);

const BOOLEAN_SETTINGS: ReadonlySet<keyof AppSettings> = new Set(["pet_enabled"]);

interface FocusTarget {
  sessionId: string;
  messageId: string;
  nonce: number;
}

interface DraftRestore {
  sessionId: string;
  text: string;
  nonce: number;
}

interface AppStoreValue {
  sessions: Session[];
  activeSessionId: string | null;
  messages: Record<string, ChatMessage[]>;
  settings: AppSettings;
  resolvedTheme: ResolvedTheme;
  apiKeyStatus: boolean | null;
  apiKeyError: string | null;
  searchResults: SearchResult[];
  searchQuery: string;
  searching: boolean;
  streamingIds: Record<string, boolean>;
  stoppedMessageIds: string[];
  searchStatus: Record<string, string>;
  chatError: string | null;
  /** True once the startup load (settings/sessions/messages) has settled. */
  initialized: boolean;
  focusTarget: FocusTarget | null;
  draftRestore: DraftRestore | null;
  selectSession: (id: string) => void;
  createNewSession: () => Promise<void>;
  deleteSession: (id: string) => Promise<void>;
  renameSession: (id: string, title: string) => Promise<void>;
  updateSessionConfig: (
    id: string,
    patch: {
      model?: string;
      reasoningEffort?: ReasoningEffort;
      webSearchEnabled?: boolean;
    },
  ) => Promise<void>;
  sendMessage: (text: string) => Promise<void>;
  editMessage: (messageId: string, text: string) => Promise<void>;
  stopGeneration: (sessionId: string) => Promise<void>;
  summarizeTitle: (sessionId: string) => Promise<void>;
  performSearch: (query: string) => Promise<void>;
  saveSetting: (key: keyof AppSettings, value: string | boolean | number | null) => Promise<void>;
  setPetEnabled: (enabled: boolean) => Promise<void>;
  saveApiKey: (key: string) => Promise<void>;
  removeApiKey: () => Promise<void>;
  refreshApiKeyStatus: () => Promise<void>;
  jumpToResult: (result: SearchResult) => void;
  clearChatError: () => void;
}

const AppStoreContext = createContext<AppStoreValue | null>(null);

export function AppStoreProvider({ children }: { children: React.ReactNode }) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Record<string, ChatMessage[]>>({});
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  const [apiKeyStatus, setApiKeyStatus] = useState<boolean | null>(null);
  const [apiKeyError, setApiKeyError] = useState<string | null>(null);
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [streamingIds, setStreamingIds] = useState<Record<string, boolean>>({});
  const [stoppedMessageIds, setStoppedMessageIds] = useState<string[]>([]);
  const [searchStatus, setSearchStatus] = useState<Record<string, string>>({});
  const [chatError, setChatError] = useState<string | null>(null);
  const [initialized, setInitialized] = useState(false);
  const [focusTarget, setFocusTarget] = useState<FocusTarget | null>(null);
  const [draftRestore, setDraftRestore] = useState<DraftRestore | null>(null);
  const [prefersDark, setPrefersDark] = useState<boolean>(() => systemPrefersDark());
  const lastSent = useRef<{ sessionId: string; text: string } | null>(null);
  /** Assistant message currently streaming per session, for the stop action. */
  const activeAssistantIds = useRef<Record<string, string>>({});
  /** Live mirror of `messages`, readable by the stable `applyStreamEvent`
   * callback (which must not depend on state that changes every delta). */
  const messagesRef = useRef<Record<string, ChatMessage[]>>({});
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const resolvedTheme = resolveTheme(settings.theme, prefersDark);

  useEffect(() => subscribeSystemTheme(setPrefersDark), []);

  useEffect(() => {
    applyTheme(resolvedTheme);
  }, [resolvedTheme]);

  useEffect(() => {
    applyFont(settings.font_family, settings.font_scale);
  }, [settings.font_family, settings.font_scale]);

  useEffect(() => {
    let cancelled = false;
    Promise.all([
      api.getSettings(),
      api.getSessions(),
      api.getSystemLocale().catch(() => null),
    ])
      .then(async ([loadedSettings, loadedSessions, systemLocale]) => {
        if (cancelled) return;
        setSystemLocale(systemLocale);
        setSettings(loadedSettings);
        setSessions(loadedSessions);
        await i18n.changeLanguage(resolveLanguage(loadedSettings.language));
        if (loadedSessions.length === 0) {
          return api.createSession({
            systemPrompt: renderSystemPrompt(
              loadedSettings.system_prompt || i18n.t("settings.systemPromptDefault"),
              loadedSettings.model,
            ),
          });
        }
        setActiveSessionId(loadedSessions[0].id);
        void api
          .getMessages(loadedSessions[0].id)
          .then((loaded) => {
            if (!cancelled) setMessages((prev) => ({ ...prev, [loadedSessions[0].id]: loaded }));
          })
          .catch((error) => {
            if (!cancelled) setChatError(String(error));
          });
        return null;
      })
      .then((created) => {
        if (cancelled || !created) return;
        setSessions((prev) => [created, ...prev]);
        setActiveSessionId(created.id);
        setMessages((prev) => ({ ...prev, [created.id]: [] }));
      })
      .catch((error) => setChatError(String(error)))
      .finally(() => {
        // Loading is over once the startup load settles, success or failure.
        if (!cancelled) setInitialized(true);
      });

    api
      .getApiKeyStatus()
      .then((ready) => {
        if (!cancelled) setApiKeyStatus(ready);
      })
      .catch((error) => {
        if (!cancelled) {
          setApiKeyStatus(false);
          setApiKeyError(String(error));
        }
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const selectSession = useCallback((id: string) => {
    setActiveSessionId(id);
    void api
      .getMessages(id)
      .then((loaded) => {
        setMessages((current) => ({ ...current, [id]: loaded }));
      })
      .catch((error) => setChatError(String(error)));
  }, []);

  const createNewSession = useCallback(async () => {
    const active = sessions.find((s) => s.id === activeSessionId);
    const session = await api.createSession({
      model: active?.model ?? settings.model,
      reasoningEffort: active?.reasoning_effort ?? "high",
      webSearchEnabled: active?.web_search_enabled ?? false,
      systemPrompt: renderSystemPrompt(
        settings.system_prompt || i18n.t("settings.systemPromptDefault"),
        active?.model ?? settings.model,
      ),
    });
    // The backend reuses the existing blank session, so don't add a duplicate
    // entry when "new chat" is clicked while one is already open.
    setSessions((prev) => (prev.some((s) => s.id === session.id) ? prev : [session, ...prev]));
    setActiveSessionId(session.id);
    setMessages((prev) => (prev[session.id] ? prev : { ...prev, [session.id]: [] }));
    setFocusTarget(null);
  }, [sessions, activeSessionId, settings.model, settings.system_prompt]);

  const deleteSession = useCallback(async (id: string) => {
    await api.deleteSession(id);
    setSessions((prev) => prev.filter((s) => s.id !== id));
    setMessages((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setActiveSessionId((current) => (current === id ? null : current));
  }, []);

  const renameSession = useCallback(async (id: string, title: string) => {
    const updated = await api.renameSession(id, title);
    setSessions((prev) => prev.map((s) => (s.id === id ? updated : s)));
  }, []);

  const updateSessionConfig = useCallback(
    async (
      id: string,
      patch: {
        model?: string;
        reasoningEffort?: ReasoningEffort;
        webSearchEnabled?: boolean;
      },
    ) => {
      const updated = await api.updateSessionConfig(id, patch);
      setSessions((prev) => prev.map((s) => (s.id === id ? updated : s)));
    },
    [],
  );

  const applyStreamEvent = useCallback((sessionId: string, event: StreamEvent) => {
    switch (event.type) {
      case "message_started":
        if (event.message.role === "user") {
          setSessions((prev) =>
            prev.map((s) =>
              s.id === sessionId
                ? { ...s, last_user_message_at: event.message.created_at }
                : s,
            ),
          );
        }
        if (event.message.role === "assistant") {
          activeAssistantIds.current[sessionId] = event.message.id;
        }
        setMessages((prev) => {
          const list = prev[sessionId] ?? [];
          const index = list.findIndex((m) => m.id === event.message.id);
          if (index >= 0) {
            const next = [...list];
            next[index] = event.message;
            return { ...prev, [sessionId]: next };
          }
          return { ...prev, [sessionId]: [...list, event.message] };
        });
        break;
      case "reasoning_delta":
      case "text_delta":
        setMessages((prev) => {
          const list = prev[sessionId] ?? [];
          const index = list.findIndex((m) => m.id === event.message_id);
          if (index < 0) return prev;
          const next = [...list];
          const message = next[index];
          next[index] =
            event.type === "reasoning_delta"
              ? { ...message, reasoning: message.reasoning + event.delta }
              : { ...message, content: message.content + event.delta };
          return { ...prev, [sessionId]: next };
        });
        break;
      case "search_status":
        setSearchStatus((prev) => ({ ...prev, [sessionId]: event.status }));
        break;
      case "done":
        delete activeAssistantIds.current[sessionId];
        setMessages((prev) => {
          const list = prev[sessionId] ?? [];
          const next = list.map((m) => (m.id === event.message.id ? event.message : m));
          return { ...prev, [sessionId]: next };
        });
        setSearchStatus((prev) => {
          const next = { ...prev };
          delete next[sessionId];
          return next;
        });
        break;
      case "error":
        setMessages((prev) => {
          const list = prev[sessionId] ?? [];
          const next = list.map((m) =>
            m.id === event.message_id
              ? { ...m, status: "error" as const, error: event.message }
              : m,
          );
          return { ...prev, [sessionId]: next };
        });
        setChatError(event.message);
        if (lastSent.current?.sessionId === sessionId) {
          setDraftRestore({
            sessionId,
            text: lastSent.current.text,
            nonce: Date.now(),
          });
        }
        break;
      case "session_updated":
        setSessions((prev) => prev.map((s) => (s.id === event.session.id ? event.session : s)));
        break;
      case "messages_truncated":
        setMessages((prev) => {
          const list = prev[sessionId] ?? [];
          const index = list.findIndex((m) => m.id === event.after_message_id);
          if (index < 0) return prev;
          // Keep the edited message (the `message_started` event that follows
          // re-sends its updated content) and drop everything after it.
          return { ...prev, [sessionId]: list.slice(0, index + 1) };
        });
        setStoppedMessageIds((prev) => {
          const kept = new Set<string>((messagesRef.current[sessionId] ?? []).map((m) => m.id));
          return prev.filter((id) => kept.has(id));
        });
        setSearchStatus((prev) => {
          const next = { ...prev };
          delete next[sessionId];
          return next;
        });
        break;
    }
  }, []);

  const sendMessage = useCallback(
    async (text: string) => {
      if (!activeSessionId) return;
      if (streamingIds[activeSessionId]) return;
      setStreamingIds((prev) => ({ ...prev, [activeSessionId]: true }));
      setChatError(null);
      lastSent.current = { sessionId: activeSessionId, text };
      try {
        await api.sendMessage(
          activeSessionId,
          text,
          resolveLanguage(settings.language),
          (event) => applyStreamEvent(activeSessionId, event),
        );
      } catch (error) {
        setChatError(String(error));
        setDraftRestore({
          sessionId: activeSessionId,
          text,
          nonce: Date.now(),
        });
      } finally {
        setStreamingIds((prev) => ({ ...prev, [activeSessionId]: false }));
      }
    },
    [activeSessionId, streamingIds, settings.language, applyStreamEvent],
  );

  const editMessage = useCallback(
    async (messageId: string, text: string) => {
      if (!activeSessionId) return;
      if (streamingIds[activeSessionId]) return;
      const trimmed = text.trim();
      if (!trimmed) return;
      const target = (messages[activeSessionId] ?? []).find((m) => m.id === messageId);
      if (!target || target.role !== "user") return;
      // Nothing changes if the content is the same as what was already sent.
      if (target.content.trim() === trimmed) return;
      setStreamingIds((prev) => ({ ...prev, [activeSessionId]: true }));
      setChatError(null);
      try {
        await api.editMessage(
          messageId,
          trimmed,
          resolveLanguage(settings.language),
          (event) => applyStreamEvent(activeSessionId, event),
        );
      } catch (error) {
        setChatError(String(error));
      } finally {
        setStreamingIds((prev) => ({ ...prev, [activeSessionId]: false }));
      }
    },
    [activeSessionId, streamingIds, messages, settings.language, applyStreamEvent],
  );

  const stopGeneration = useCallback(async (sessionId: string) => {
    const messageId = activeAssistantIds.current[sessionId];
    try {
      await api.stopGeneration(sessionId);
      if (messageId) {
        // Keep a short trail so the "stopped" note survives re-renders without
        // growing without bound.
        setStoppedMessageIds((prev) =>
          prev.includes(messageId) ? prev : [...prev, messageId].slice(-20),
        );
      }
    } catch (error) {
      setChatError(String(error));
    }
  }, []);

  const summarizeTitle = useCallback(
    async (sessionId: string) => {
      try {
        const updated = await api.summarizeTitle(sessionId, resolveLanguage(settings.language));
        setSessions((prev) => prev.map((s) => (s.id === sessionId ? updated : s)));
      } catch (error) {
        setChatError(String(error));
      }
    },
    [settings.language],
  );

  const performSearch = useCallback(async (query: string) => {
    setSearchQuery(query);
    if (!query.trim()) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    try {
      const results = await api.search(query);
      setSearchResults(results);
    } catch (error) {
      setChatError(String(error));
    } finally {
      setSearching(false);
    }
  }, []);

  const saveSetting = useCallback(
    async (key: keyof AppSettings, value: string | boolean | number | null) => {
      const stringValue = value === null ? "" : String(value);
      await api.setSetting(key, stringValue);
      setSettings((prev) => {
        const next = { ...prev } as Record<string, unknown>;
        if (key === "pet_x" || key === "pet_y") {
          next[key] = value === null || value === "" ? null : Number(value);
        } else if (BOOLEAN_SETTINGS.has(key)) {
          next[key] = value === true;
        } else if (NUMERIC_SETTINGS.has(key)) {
          next[key] = Number(value);
        } else {
          next[key] = String(value);
        }
        return next as unknown as AppSettings;
      });
      if (key === "language") {
        void i18n.changeLanguage(resolveLanguage(String(value)));
      }
    },
    [],
  );

  const setPetEnabled = useCallback(async (enabled: boolean) => {
    // The backend command persists the setting and creates/destroys the pet
    // window; keep the local settings in sync afterwards.
    await api.setPetEnabled(enabled);
    setSettings((prev) => ({ ...prev, pet_enabled: enabled }));
  }, []);

  const refreshApiKeyStatus = useCallback(async () => {
    setApiKeyError(null);
    try {
      const ready = await api.getApiKeyStatus();
      setApiKeyStatus(ready);
    } catch (error) {
      setApiKeyStatus(false);
      setApiKeyError(String(error));
    }
  }, []);

  const saveApiKey = useCallback(
    async (key: string) => {
      try {
        await api.setApiKey(key);
        await refreshApiKeyStatus();
      } catch (error) {
        setApiKeyError(String(error));
      }
    },
    [refreshApiKeyStatus],
  );

  const removeApiKey = useCallback(async () => {
    try {
      await api.clearApiKey();
      await refreshApiKeyStatus();
    } catch (error) {
      setApiKeyError(String(error));
    }
  }, [refreshApiKeyStatus]);

  const jumpToResult = useCallback((result: SearchResult) => {
    setActiveSessionId(result.session_id);
    setSearchQuery("");
    setSearchResults([]);
    if (result.message_id) {
      setFocusTarget({
        sessionId: result.session_id,
        messageId: result.message_id,
        nonce: Date.now(),
      });
    } else {
      setFocusTarget(null);
    }
  }, []);

  const clearChatError = useCallback(() => setChatError(null), []);

  const value = useMemo<AppStoreValue>(
    () => ({
      sessions,
      activeSessionId,
      messages,
      settings,
      resolvedTheme,
      apiKeyStatus,
      apiKeyError,
      searchResults,
      searchQuery,
      searching,
      streamingIds,
      stoppedMessageIds,
      searchStatus,
      chatError,
      initialized,
      focusTarget,
      draftRestore,
      selectSession,
      createNewSession,
      deleteSession,
      renameSession,
      updateSessionConfig,
      sendMessage,
      editMessage,
      stopGeneration,
      summarizeTitle,
      performSearch,
      saveSetting,
      setPetEnabled,
      saveApiKey,
      removeApiKey,
      refreshApiKeyStatus,
      jumpToResult,
      clearChatError,
    }),
    [
      sessions,
      activeSessionId,
      messages,
      settings,
      resolvedTheme,
      apiKeyStatus,
      apiKeyError,
      searchResults,
      searchQuery,
      searching,
      streamingIds,
      stoppedMessageIds,
      searchStatus,
      chatError,
      initialized,
      focusTarget,
      draftRestore,
      selectSession,
      createNewSession,
      deleteSession,
      renameSession,
      updateSessionConfig,
      sendMessage,
      editMessage,
      stopGeneration,
      summarizeTitle,
      performSearch,
      saveSetting,
      setPetEnabled,
      saveApiKey,
      removeApiKey,
      refreshApiKeyStatus,
      jumpToResult,
      clearChatError,
    ],
  );

  return <AppStoreContext.Provider value={value}>{children}</AppStoreContext.Provider>;
}

export function useAppStore(): AppStoreValue {
  const value = useContext(AppStoreContext);
  if (!value) throw new Error("useAppStore must be used within AppStoreProvider");
  return value;
}
