import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronUp,
  Globe,
  Gauge,
  Cpu,
  Loader2,
  MessageSquareDashed,
  ScrollText,
  Send,
  Sparkles,
  Square,
  X,
} from "lucide-react";

import { useAppStore } from "../stores/AppStore";
import {
  MODEL_OPTIONS,
  REASONING_EFFORTS,
  type ChatMessage,
  type ReasoningEffort,
} from "../types";
import { MessageItem } from "./MessageItem";
import { Select } from "./Select";

const EFFORT_KEYS: Record<ReasoningEffort, string> = {
  none: "chat.effortNone",
  low: "chat.effortLow",
  high: "chat.effortHigh",
  max: "chat.effortMax",
};

const TEXTAREA_MAX_HEIGHT = 160;
/** Distance from the bottom, in pixels, still considered "at the bottom". */
const BOTTOM_THRESHOLD = 80;
/** Distance from the top, in pixels, still considered "at the top". */
const TOP_THRESHOLD = 40;

export function ChatView() {
  const { t } = useTranslation();
  const {
    activeSessionId,
    sessions,
    messages,
    settings,
    streamingIds,
    stoppedMessageIds,
    searchStatus,
    focusTarget,
    draftRestore,
    chatError,
    clearChatError,
    updateSessionConfig,
    renameSession,
    summarizeTitle,
    sendMessage,
    editMessage,
    stopGeneration,
  } = useAppStore();

  const session = sessions.find((s) => s.id === activeSessionId) ?? null;
  const list = activeSessionId ? messages[activeSessionId] ?? [] : [];
  const streaming = activeSessionId ? Boolean(streamingIds[activeSessionId]) : false;
  const status = activeSessionId ? searchStatus[activeSessionId] : undefined;

  const [titleDraft, setTitleDraft] = useState(session?.title ?? "");
  const [draft, setDraft] = useState("");
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  // Inline editing of a sent user message: the message id being edited and
  // the current textarea content.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [isNearTop, setIsNearTop] = useState(true);
  // Ref mirrors of `isNearBottom`/`isNearTop` so stable observers (scroll /
  // resize) can read the latest values without re-subscribing.
  const isNearBottomRef = useRef(true);
  const isNearTopRef = useRef(true);
  const messagesRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const setNearBottom = (value: boolean) => {
    isNearBottomRef.current = value;
    setIsNearBottom(value);
  };

  const setNearTop = (value: boolean) => {
    isNearTopRef.current = value;
    setIsNearTop(value);
  };

  /** Jumps the message list straight to the newest message. A direct scrollTop
   * write is used instead of a smooth scroll: every streaming delta restarts
   * a smooth animation, which can never catch up with fast output and leaves
   * the panel looking frozen. */
  const stickToBottom = () => {
    const element = messagesRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  };

  useEffect(() => {
    setTitleDraft(session?.title ?? "");
  }, [session?.id, session?.title]);

  const isElementNearBottom = (element: HTMLDivElement) =>
    element.scrollHeight - element.scrollTop - element.clientHeight <= BOTTOM_THRESHOLD;
  const isElementNearTop = (element: HTMLDivElement) => element.scrollTop <= TOP_THRESHOLD;

  // Reopening a chat always starts pinned to the latest message.
  useEffect(() => {
    setNearBottom(true);
  }, [activeSessionId]);

  useEffect(() => {
    const element = messagesRef.current;
    if (!element) return;
    const handleScroll = () => {
      setNearBottom(isElementNearBottom(element));
      setNearTop(isElementNearTop(element));
    };
    element.addEventListener("scroll", handleScroll, { passive: true });
    return () => element.removeEventListener("scroll", handleScroll);
  }, []);

  // New content only pulls the view down when the user is already at (or
  // near) the bottom, or has not scrolled away from it. Scrolling up to read
  // earlier text is never interrupted by streaming output.
  useEffect(() => {
    if (isNearBottomRef.current) {
      stickToBottom();
    }
  }, [list, streaming]);

  // Layout shifts that grow content without a new `list` reference — the
  // web-search status bar popping in, or the reply panel suddenly appearing
  // once reasoning finishes — are caught here and re-pinned to the bottom.
  useEffect(() => {
    const element = messagesRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => {
      if (isNearBottomRef.current) {
        element.scrollTop = element.scrollHeight;
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Re-derive the top state from the real scroll position whenever the list
  // is replaced (e.g. switching to a session too short to scroll, where no
  // scroll event fires).
  useEffect(() => {
    const element = messagesRef.current;
    if (element) setNearTop(isElementNearTop(element));
  }, [list, activeSessionId]);

  const scrollToBottom = () => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    setNearBottom(true);
  };

  const scrollToTop = () => {
    messagesRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    setNearTop(true);
  };

  useEffect(() => {
    if (!focusTarget || focusTarget.sessionId !== activeSessionId) return;
    setHighlightedId(focusTarget.messageId);
    const frame = requestAnimationFrame(() => {
      document
        .getElementById(`msg-${focusTarget.messageId}`)
        ?.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    const timer = window.setTimeout(() => setHighlightedId(null), 2500);
    return () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [focusTarget, activeSessionId]);

  useEffect(() => {
    if (draftRestore && draftRestore.sessionId === activeSessionId) {
      setDraft(draftRestore.text);
    }
  }, [draftRestore, activeSessionId]);

  // Leave edit mode when switching chats or when a new generation starts.
  useEffect(() => {
    setEditingId(null);
  }, [activeSessionId, streaming]);

  // Grow the textarea with its content, up to a fixed ceiling.
  useLayoutEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, TEXTAREA_MAX_HEIGHT)}px`;
  }, [draft]);

  if (!session) {
    return (
      <main className="chat-view empty-view">
        <div className="chat-empty">
          <MessageSquareDashed size={44} strokeWidth={1.5} />
          <div className="chat-empty-title">{t("chat.noSessionTitle")}</div>
          <div className="chat-empty-hint">{t("chat.noSessionHint")}</div>
        </div>
      </main>
    );
  }

  const submit = () => {
    if (!draft.trim() || streaming) return;
    void sendMessage(draft);
    setDraft("");
  };

  const commitTitle = () => {
    const next = titleDraft.trim();
    if (next && next !== session.title) {
      void renameSession(session.id, next);
    } else if (!next) {
      setTitleDraft(session.title);
    }
  };

  const requestEdit = (message: ChatMessage) => {
    setEditingId(message.id);
    setEditDraft(message.content);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditDraft("");
  };

  const saveEdit = (message: ChatMessage) => {
    // The store ignores empty / unchanged edits; close the editor regardless.
    setEditingId(null);
    setEditDraft("");
    void editMessage(message.id, editDraft);
  };

  return (
    <main className="chat-view">
      <header className="chat-header">
        <input
          className="title-input"
          value={titleDraft}
          placeholder={t("chat.newChat")}
          onChange={(event) => setTitleDraft(event.target.value)}
          onBlur={commitTitle}
          onKeyDown={(event) => {
            if (event.key === "Enter") event.currentTarget.blur();
          }}
        />
        <button className="header-button" onClick={() => void summarizeTitle(session.id)}>
          <Sparkles size={14} />
          {t("chat.summarizeTitle")}
        </button>
      </header>

      {chatError ? (
        <div className="chat-error-banner">
          <span>{chatError}</span>
          <button onClick={clearChatError} aria-label={t("chat.closeError")}>
            <X size={15} />
          </button>
        </div>
      ) : null}

      <div className="messages-area">
        <div className="messages" ref={messagesRef}>
          {list.length === 0 ? (
            <div className="chat-empty">
              <Sparkles size={40} strokeWidth={1.5} />
              <div className="chat-empty-title">{t("chat.emptyTitle")}</div>
              <div className="chat-empty-hint">{t("chat.emptyHint")}</div>
            </div>
          ) : (
            <div className="messages-inner">
              {session.system_prompt ? (
                <details className="system-prompt-banner">
                  <summary>
                    <ScrollText size={13} />
                    <span>{t("chat.systemPromptBanner")}</span>
                    <ChevronDown className="reasoning-chevron" size={13} />
                  </summary>
                  <div className="system-prompt-banner-content">{session.system_prompt}</div>
                </details>
              ) : null}
              {list.map((message) => (
                <MessageItem
                  key={message.id}
                  message={message}
                  collapseReasoning={settings.collapse_reasoning}
                  highlighted={highlightedId === message.id}
                  stopped={stoppedMessageIds.includes(message.id)}
                  editing={editingId === message.id}
                  editDraft={editDraft}
                  onEditRequest={requestEdit}
                  onEditDraftChange={setEditDraft}
                  onSaveEdit={saveEdit}
                  onCancelEdit={cancelEdit}
                />
              ))}
            </div>
          )}
          <div ref={messagesEndRef} />
        </div>

        {!isNearTop && list.length > 0 ? (
          <button
            type="button"
            className="scroll-to-top"
            onClick={scrollToTop}
            aria-label={t("chat.scrollToTop")}
            title={t("chat.scrollToTop")}
          >
            <ChevronUp size={16} />
          </button>
        ) : null}
        {!isNearBottom && list.length > 0 ? (
          <button
            type="button"
            className="scroll-to-bottom"
            onClick={scrollToBottom}
            aria-label={t("chat.scrollToBottom")}
            title={t("chat.scrollToBottom")}
          >
            <ChevronDown size={16} />
          </button>
        ) : null}
      </div>

      <footer className="chat-footer">
        <div className="chat-footer-inner">
          {status ? (
            <div className="search-status">
              <Loader2 className="spinner" size={13} />
              <span>
                {status === "completed" ? t("chat.searchCompleted") : t("chat.searching")}
              </span>
            </div>
          ) : null}
          <div className="composer">
            <textarea
              ref={textareaRef}
              value={draft}
              placeholder={t("chat.inputPlaceholder")}
              rows={1}
              disabled={streaming}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  submit();
                }
              }}
            />
            {streaming ? (
              <button
                className="send-button is-stop"
                onClick={() => void stopGeneration(session.id)}
              >
                <Square size={14} fill="currentColor" />
                {t("chat.stop")}
              </button>
            ) : (
              <button className="send-button" onClick={submit} disabled={!draft.trim()}>
                <Send size={15} />
                {t("chat.send")}
              </button>
            )}
          </div>
          <div className="composer-controls">
            <label className="composer-control">
              <Cpu size={13} />
              <Select
                value={session.model}
                options={MODEL_OPTIONS.map((model) => ({ value: model, label: model }))}
                aria-label={t("chat.model")}
                onChange={(model) => void updateSessionConfig(session.id, { model })}
              />
            </label>
            <label className="composer-control">
              <Gauge size={13} />
              <Select
                value={session.reasoning_effort}
                options={REASONING_EFFORTS.map((effort) => ({
                  value: effort,
                  label: `${t("chat.reasoningEffort")}: ${t(EFFORT_KEYS[effort])}`,
                }))}
                aria-label={t("chat.reasoningEffort")}
                onChange={(effort) =>
                  void updateSessionConfig(session.id, {
                    reasoningEffort: effort,
                  })
                }
              />
            </label>
            <label
              className={`composer-check ${session.web_search_enabled ? "is-on" : ""}`}
              title={t("chat.webSearch")}
            >
              <input
                type="checkbox"
                checked={session.web_search_enabled}
                onChange={(event) =>
                  void updateSessionConfig(session.id, {
                    webSearchEnabled: event.target.checked,
                  })
                }
              />
              <Globe size={13} />
              <span>{t("chat.webSearch")}</span>
            </label>
          </div>
        </div>
      </footer>
    </main>
  );
}
