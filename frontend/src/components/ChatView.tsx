import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  ChevronDown,
  ChevronUp,
  Globe,
  Gauge,
  Cpu,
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
/** Distance from the bottom, in pixels, still considered "at the bottom".
 *  Only ever evaluated against a user-initiated scroll: scrolling further up
 *  than this stops the auto-follow, scrolling back within it resumes it.
 *  Content growth never runs through this check, so the value can stay
 *  forgiving enough that inertial scrolling still lands inside it. */
const BOTTOM_THRESHOLD = 24;
/** Distance from the top, in pixels, still considered "at the top". */
const TOP_THRESHOLD = 40;
/** Keys that scroll the list upwards, away from the newest output. */
const UP_KEYS = new Set(["ArrowUp", "PageUp", "Home"]);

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
  const hasMessages = list.length > 0;
  const streaming = activeSessionId ? Boolean(streamingIds[activeSessionId]) : false;
  const status = activeSessionId ? searchStatus[activeSessionId] : undefined;

  const [titleDraft, setTitleDraft] = useState(session?.title ?? "");
  const [draft, setDraft] = useState("");
  // While a reply streams the textarea is empty (draft is cleared on send) and
  // disabled, so its placeholder doubles as a status bar: prefer the web
  // search state, then in-progress text, else reasoning / still initializing.
  const latestMessage = list[list.length - 1];
  const streamingStatus =
    streaming && !draft
      ? status !== undefined && status !== "completed"
        ? t("chat.searching")
        : latestMessage?.role === "assistant" &&
            latestMessage.status === "streaming" &&
            latestMessage.content
          ? t("chat.replying")
          : t("chat.thinkingInProgress")
      : null;
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  // Inline editing of a sent user message: the message id being edited and
  // the current textarea content.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [isNearBottom, setIsNearBottom] = useState(true);
  const [isNearTop, setIsNearTop] = useState(true);
  // Whether new output should keep pulling the view down. Only a real user
  // scroll gesture turns this off — never a measurement taken after content
  // grew. Growing content pushes the bottom edge away from a viewer who is
  // still pinned to it, so deriving this from the DOM after a delta reads as
  // "scrolled away" on the very first delta and would kill auto-scroll for
  // the rest of the reply.
  const autoFollowRef = useRef(true);
  // Raised while a user scroll gesture (wheel / touch / key / scrollbar drag)
  // is in flight, so the scroll listener can tell the user's own scrolling
  // apart from the scrolling this component performs itself.
  const userGestureRef = useRef(false);
  const gestureTimerRef = useRef<number | null>(null);
  // What the reader is looking at while not following, so a sudden content
  // shrink cannot drag them away from it. See `captureAnchor`.
  const anchorRef = useRef<{ element: HTMLElement; offset: number } | null>(null);
  // Last known content height, used to recognise a shrink-driven clamp.
  const lastContentHeightRef = useRef(0);
  const isNearTopRef = useRef(true);
  const messagesRef = useRef<HTMLDivElement>(null);
  const messagesInnerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const setNearTop = (value: boolean) => {
    isNearTopRef.current = value;
    setIsNearTop(value);
  };

  /** Jumps the view to the newest content. A direct `scrollTop` write, never a
   *  smooth scroll: streaming mutates the DOM continuously and every mutation
   *  restarts a smooth animation, so it would never reach the end. */
  const stickToBottom = () => {
    const element = messagesRef.current;
    if (element) element.scrollTop = element.scrollHeight;
  };

  /** Remembers what the reader is looking at: the topmost message still in
   *  view, plus its offset from the top edge. Needed because content can
   *  suddenly get shorter — a finished reply collapses its reasoning block —
   *  and the browser then clamps any `scrollTop` past the new maximum straight
   *  to the bottom, yanking the reader to the end of the chat. WebKitGTK has
   *  no `overflow-anchor` support, so the anchor is maintained by hand. */
  const captureAnchor = () => {
    const port = messagesRef.current;
    const content = messagesInnerRef.current;
    if (!port || !content) {
      anchorRef.current = null;
      return;
    }
    const top = port.scrollTop;
    for (const child of Array.from(content.children)) {
      const element = child as HTMLElement;
      if (element.offsetTop + element.offsetHeight > top) {
        anchorRef.current = { element, offset: element.offsetTop - top };
        return;
      }
    }
    anchorRef.current = null;
  };

  /** Puts the anchored message back where the reader had it. */
  const restoreAnchor = () => {
    const port = messagesRef.current;
    const anchor = anchorRef.current;
    if (!port || !anchor || !anchor.element.isConnected) return;
    const target = anchor.element.offsetTop - anchor.offset;
    const max = port.scrollHeight - port.clientHeight;
    if (target <= max) {
      port.scrollTop = target;
      return;
    }
    // The content shrank so much that the old position no longer exists —
    // typically the reader was inside a reasoning block that just collapsed
    // itself away. Fall back to showing that message from its top instead of
    // letting the browser clamp them to the very end of the chat.
    port.scrollTop = Math.min(anchor.element.offsetTop, max);
  };

  /** Re-arms auto-follow after an explicit request to see the latest output. */
  const resumeFollowing = () => {
    autoFollowRef.current = true;
    anchorRef.current = null;
    setIsNearBottom(true);
  };

  const isElementNearBottom = (element: HTMLDivElement) =>
    element.scrollHeight - element.scrollTop - element.clientHeight <= BOTTOM_THRESHOLD;
  const isElementNearTop = (element: HTMLDivElement) => element.scrollTop <= TOP_THRESHOLD;

  useEffect(() => {
    setTitleDraft(session?.title ?? "");
  }, [session?.id, session?.title]);

  // Reopening a chat always starts pinned to the latest message.
  useEffect(() => {
    resumeFollowing();
  }, [activeSessionId]);

  // Scroll and gesture listeners. `.messages` only exists once a session has
  // rendered, and on launch the active session loads asynchronously, so the
  // element may mount after this effect first runs (ref still null then) —
  // re-run it whenever the session changes so a (re)mounted list always gets
  // the listeners.
  useEffect(() => {
    const element = messagesRef.current;
    if (!element) return;

    const noteGesture = (event: Event) => {
      userGestureRef.current = true;
      // Stop following the instant an upward gesture arrives, without waiting
      // for the scroll event it will produce: scroll events are dispatched
      // asynchronously, so a delta (or a reply finishing) in between would
      // still see following switched on and yank the view back down. A small
      // nudge that stays within `BOTTOM_THRESHOLD` is undone by the scroll
      // handler below, which re-reads the real position.
      const movingUp =
        (event.type === "wheel" && (event as WheelEvent).deltaY < 0) ||
        (event.type === "keydown" && UP_KEYS.has((event as KeyboardEvent).key));
      if (movingUp) autoFollowRef.current = false;
      if (gestureTimerRef.current !== null) window.clearTimeout(gestureTimerRef.current);
      // Hold the flag up briefly so momentum / inertial scroll events that
      // land after the gesture itself still count as the user's own.
      gestureTimerRef.current = window.setTimeout(() => {
        userGestureRef.current = false;
        gestureTimerRef.current = null;
      }, 300);
    };

    const handleScroll = () => {
      const nearBottom = isElementNearBottom(element);
      setNearTop(isElementNearTop(element));
      // A shrink that lands exactly at the bottom is the browser clamping a
      // now-out-of-range `scrollTop`, not the reader scrolling. Telling the
      // two apart matters because a gesture moments earlier still counts as
      // "in flight", and treating the clamp as intent would re-arm following
      // and drag the reader to the end of the chat.
      const shrank = element.scrollHeight < lastContentHeightRef.current;
      lastContentHeightRef.current = element.scrollHeight;
      const clampedToBottom = shrank && nearBottom;

      if (userGestureRef.current && !clampedToBottom) {
        // The user is driving: wherever they land is exactly their intent.
        autoFollowRef.current = nearBottom;
        // Remember what they are reading so a later content shrink can put it
        // back. Only user-driven scrolls may set the anchor — a scroll caused
        // by us, or by a clamp, would overwrite it with the very position we
        // are trying to undo.
        if (!nearBottom) captureAnchor();
      }
      // Without a gesture this scroll came from us re-pinning, or from a
      // clamp. Neither may re-arm following: that only happens on a user
      // gesture or an explicit `resumeFollowing()`.
      setIsNearBottom(autoFollowRef.current || nearBottom);
    };

    element.addEventListener("scroll", handleScroll, { passive: true });
    element.addEventListener("wheel", noteGesture, { passive: true });
    element.addEventListener("touchstart", noteGesture, { passive: true });
    element.addEventListener("touchmove", noteGesture, { passive: true });
    element.addEventListener("pointerdown", noteGesture, { passive: true });
    element.addEventListener("keydown", noteGesture);
    return () => {
      element.removeEventListener("scroll", handleScroll);
      element.removeEventListener("wheel", noteGesture);
      element.removeEventListener("touchstart", noteGesture);
      element.removeEventListener("touchmove", noteGesture);
      element.removeEventListener("pointerdown", noteGesture);
      element.removeEventListener("keydown", noteGesture);
      if (gestureTimerRef.current !== null) {
        window.clearTimeout(gestureTimerRef.current);
        gestureTimerRef.current = null;
      }
    };
  }, [activeSessionId]);

  // Streaming follow: re-pin on every delta while following is on. Runs as a
  // layout effect so the jump lands in the same frame as the new content and
  // the view never flashes a stale position.
  useLayoutEffect(() => {
    if (autoFollowRef.current) stickToBottom();
  }, [list, streaming]);

  // Content that grows without a new `list` reference — the reply panel
  // appearing once reasoning ends, code blocks getting highlighted, the
  // reasoning block being expanded — is caught here.
  // The observer watches the inner wrapper, not `.messages`: the scroll port
  // is a flex child with a fixed height, so it never resizes when messages
  // grow, and an observer on it would only ever fire on window resize.
  useEffect(() => {
    const content = messagesInnerRef.current;
    if (!content) return;
    const observer = new ResizeObserver(() => {
      if (autoFollowRef.current) stickToBottom();
      // Not following: the height change must not move the reader. This is
      // what keeps the collapsing reasoning block of a just-finished reply
      // from clamping them to the bottom of the chat.
      else restoreAnchor();
      const port = messagesRef.current;
      if (port) lastContentHeightRef.current = port.scrollHeight;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }, [activeSessionId, hasMessages]);

  // Re-derive the top state from the real scroll position whenever the list
  // is replaced (e.g. switching to a session too short to scroll, where no
  // scroll event fires).
  useEffect(() => {
    const element = messagesRef.current;
    if (element) setNearTop(isElementNearTop(element));
  }, [list, activeSessionId]);

  const scrollToBottom = () => {
    // Clicking the button is an explicit request to follow again.
    resumeFollowing();
    if (streaming) {
      stickToBottom();
    } else {
      messagesEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
    }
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
    // Sending is an explicit "show me this reply": follow again even if the
    // user had scrolled up to read earlier messages before sending.
    resumeFollowing();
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
    // Re-requesting a reply is the same explicit intent as sending one.
    resumeFollowing();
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
            <div className="messages-inner" ref={messagesInnerRef}>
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
          <div className="composer">
            <textarea
              ref={textareaRef}
              value={draft}
              placeholder={streamingStatus ? `⟳ ${streamingStatus}` : t("chat.inputPlaceholder")}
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
