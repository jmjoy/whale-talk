import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AppSettings, ChatMessage, Session, StreamEvent } from "../types";

/* ==========================================================================
   Auto-scroll regression tests.

   This behaviour has broken three times (commits 0af3bce, 1f9e4df, and the
   follow-up fix) because every failure mode lives in the interaction between
   scroll geometry and streaming updates — something jsdom does not model at
   all: it reports 0 for every height and never clamps `scrollTop`.

   So these tests bring their own minimal layout engine (`createFakeLayout`).
   It stacks the message elements, reports believable geometry, and — crucially
   — clamps `scrollTop` when content shrinks exactly like a browser does. That
   clamp is what used to yank readers to the bottom of the chat.

   Each test pins down one contract that a past regression violated.
   ========================================================================== */

const SESSION: Session = {
  id: "s1",
  title: "Chat",
  web_search_enabled: false,
  model: "deepseek-v4-flash",
  reasoning_effort: "high",
  system_prompt: "",
  created_at: 1,
  updated_at: 1,
  last_user_message_at: 1,
};

const SETTINGS: AppSettings = {
  language: "en",
  model: "deepseek-v4-flash",
  collapse_reasoning: "collapsed_after_done",
  pet_x: null,
  pet_y: null,
  pet_enabled: false,
  pet_scale: 100,
  theme: "light",
  background_preset: "none",
  background_opacity: 0,
  background_blur: 0,
  api_base_url: "",
  system_prompt: "",
  font_family: "",
  font_scale: 100,
};

function message(id: string, role: "user" | "assistant", seq: number): ChatMessage {
  return {
    id,
    session_id: "s1",
    role,
    content: role === "user" ? `question ${seq}` : `answer ${seq}`,
    reasoning: "",
    status: "done",
    seq,
    created_at: seq,
  };
}

const HISTORY: ChatMessage[] = Array.from({ length: 8 }, (_, i) =>
  message(`h${i}`, i % 2 === 0 ? "user" : "assistant", i),
);

/** Lets a test push stream events into the component under test. */
let emit: (event: StreamEvent) => void = () => {};
let finishStream: () => void = () => {};

vi.mock("../lib/api", () => {
  const startStream = (
    _a: unknown,
    _b: unknown,
    _c: unknown,
    onEvent: (event: StreamEvent) => void,
  ) => {
    emit = onEvent;
    return new Promise<void>((resolve) => {
      finishStream = resolve;
    });
  };
  return {
    getSessions: vi.fn(async () => [SESSION]),
    getMessages: vi.fn(async () => HISTORY),
    getSettings: vi.fn(async () => SETTINGS),
    getSystemLocale: vi.fn(async () => "en"),
    getApiKeyStatus: vi.fn(async () => true),
    createSession: vi.fn(async () => SESSION),
    deleteSession: vi.fn(async () => {}),
    renameSession: vi.fn(async () => SESSION),
    updateSessionConfig: vi.fn(async () => SESSION),
    summarizeTitle: vi.fn(async () => SESSION),
    search: vi.fn(async () => []),
    setSetting: vi.fn(async () => {}),
    setApiKey: vi.fn(async () => {}),
    clearApiKey: vi.fn(async () => {}),
    stopGeneration: vi.fn(async () => true),
    toggleMainWindow: vi.fn(async () => {}),
    setPetEnabled: vi.fn(async () => {}),
    setPetHitRegion: vi.fn(async () => {}),
    quitApp: vi.fn(async () => {}),
    sendMessage: vi.fn(startStream),
    editMessage: vi.fn(startStream),
  };
});

/** ResizeObserver does not exist in jsdom; collect instances so a test can
 *  fire them the way a real content-height change would. */
class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  constructor(private callback: ResizeObserverCallback) {
    FakeResizeObserver.instances.push(this);
  }
  observe() {}
  unobserve() {}
  disconnect() {}
  fire() {
    this.callback([], this as unknown as ResizeObserver);
  }
  static fireAll() {
    for (const instance of FakeResizeObserver.instances) instance.fire();
  }
}

const VIEWPORT = 400;
const MESSAGE_HEIGHT = 120;

/** Minimal stand-in for the browser's layout and scrolling. */
function createFakeLayout(port: HTMLElement, inner: HTMLElement) {
  const heights = new Map<Element, number>();
  let scrollTop = 0;

  const children = () => Array.from(inner.children);
  const heightOf = (element: Element) => heights.get(element) ?? MESSAGE_HEIGHT;
  const contentHeight = () => children().reduce((total, c) => total + heightOf(c), 0);
  const maxScroll = () => Math.max(0, contentHeight() - VIEWPORT);
  const offsetTopOf = (target: Element) => {
    let top = 0;
    for (const child of children()) {
      if (child === target) break;
      top += heightOf(child);
    }
    return top;
  };

  Object.defineProperty(port, "clientHeight", { get: () => VIEWPORT, configurable: true });
  Object.defineProperty(port, "scrollHeight", { get: () => contentHeight(), configurable: true });
  Object.defineProperty(port, "scrollTop", {
    get: () => scrollTop,
    set: (value: number) => {
      const next = Math.min(Math.max(0, value), maxScroll());
      if (next === scrollTop) return;
      scrollTop = next;
      port.dispatchEvent(new Event("scroll"));
    },
    configurable: true,
  });

  // jsdom reports 0 for all offsets; derive them from the stacked heights so
  // the reading-anchor logic has something real to work with.
  const offsetTop = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetTop");
  const offsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "offsetHeight");
  Object.defineProperty(HTMLElement.prototype, "offsetTop", {
    get(this: HTMLElement) {
      return this.parentElement === inner ? offsetTopOf(this) : 0;
    },
    configurable: true,
  });
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", {
    get(this: HTMLElement) {
      return this.parentElement === inner ? heightOf(this) : 0;
    },
    configurable: true,
  });

  return {
    get scrollTop() {
      return scrollTop;
    },
    get maxScroll() {
      return maxScroll();
    },
    atBottom: () => scrollTop >= maxScroll() - 1,
    /** Moves the view the way a real user does: a gesture, then the scroll. */
    userScrollTo(value: number) {
      fireEvent.wheel(port, { deltaY: value < scrollTop ? -240 : 240 });
      port.scrollTop = value;
    },
    /** Same, but withholds the scroll event. Browsers dispatch `scroll`
     *  asynchronously, so anything reacting to content changes in between sees
     *  a stale scroll position — the follow logic must not rely on it. */
    userScrollToDeferred(value: number) {
      fireEvent.wheel(port, { deltaY: value < scrollTop ? -240 : 240 });
      scrollTop = Math.min(Math.max(0, value), maxScroll());
    },
    /** Releases a withheld scroll event. */
    flushScroll() {
      port.dispatchEvent(new Event("scroll"));
    },
    /** Grows or shrinks one message, then reports the resize. Shrinking clamps
     *  `scrollTop` first, exactly like a browser. */
    setMessageHeight(element: Element, height: number) {
      heights.set(element, height);
      const max = maxScroll();
      if (scrollTop > max) {
        scrollTop = max;
        port.dispatchEvent(new Event("scroll"));
      }
      FakeResizeObserver.fireAll();
    },
    restore() {
      if (offsetTop) Object.defineProperty(HTMLElement.prototype, "offsetTop", offsetTop);
      if (offsetHeight) Object.defineProperty(HTMLElement.prototype, "offsetHeight", offsetHeight);
    },
  };
}

type Harness = Awaited<ReturnType<typeof mount>>;

async function mount() {
  // Imported lazily so the api mock is in place first.
  const { AppStoreProvider } = await import("../stores/AppStore");
  const { ChatView } = await import("./ChatView");

  const view = render(
    <AppStoreProvider>
      <ChatView />
    </AppStoreProvider>,
  );

  // Let the startup load (settings, sessions, messages) settle.
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  const port = view.container.querySelector(".messages") as HTMLElement;
  const inner = view.container.querySelector(".messages-inner") as HTMLElement;
  expect(port).not.toBeNull();
  expect(inner).not.toBeNull();

  const layout = createFakeLayout(port, inner);
  // Start pinned to the newest message, like a freshly opened chat.
  await act(async () => {
    port.scrollTop = layout.maxScroll;
    FakeResizeObserver.fireAll();
  });

  return { view, port, inner, layout };
}

/** Streams a user message plus an assistant reply that is still in flight. */
async function startReply() {
  await act(async () => {
    emit({ type: "message_started", message: { ...message("u1", "user", 100) } });
    emit({
      type: "message_started",
      message: { ...message("a1", "assistant", 101), content: "", status: "streaming" },
    });
  });
}

async function streamDelta(kind: "reasoning_delta" | "text_delta", delta: string) {
  await act(async () => {
    emit({ type: kind, message_id: "a1", delta } as StreamEvent);
  });
}

/** Grows the streaming reply, mirroring what real deltas do to the layout. */
async function growReply(harness: Harness, height: number) {
  const last = harness.inner.lastElementChild as Element;
  await act(async () => {
    harness.layout.setMessageHeight(last, height);
  });
}

async function send(harness: Harness, text: string) {
  const textarea = harness.view.container.querySelector("textarea") as HTMLTextAreaElement;
  await act(async () => {
    fireEvent.change(textarea, { target: { value: text } });
  });
  await act(async () => {
    fireEvent.click(harness.view.getByText("Send"));
  });
}

describe("ChatView auto-scroll", () => {
  let harness: Harness;

  beforeEach(() => {
    FakeResizeObserver.instances = [];
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  });

  afterEach(() => {
    harness?.layout.restore();
    harness?.view.unmount();
    vi.unstubAllGlobals();
  });

  it("keeps following while a reply streams in", async () => {
    harness = await mount();
    await startReply();

    // Each delta both adds text and makes the reply taller. The follow logic
    // must re-pin every time; measuring "am I at the bottom?" *after* content
    // grew always reads as "no" and used to switch following off for good.
    for (let i = 1; i <= 5; i++) {
      await streamDelta("reasoning_delta", `thinking ${i} `);
      await growReply(harness, MESSAGE_HEIGHT + i * 200);
      expect(harness.layout.atBottom()).toBe(true);
    }

    for (let i = 1; i <= 5; i++) {
      await streamDelta("text_delta", `answer ${i} `);
      await growReply(harness, MESSAGE_HEIGHT + 1000 + i * 200);
      expect(harness.layout.atBottom()).toBe(true);
    }
  });

  it("stops following once the user scrolls up, and holds their position", async () => {
    harness = await mount();
    await startReply();
    await streamDelta("text_delta", "first ");
    await growReply(harness, 600);

    await act(async () => {
      harness.layout.userScrollTo(200);
    });
    expect(harness.layout.scrollTop).toBe(200);

    for (let i = 1; i <= 5; i++) {
      await streamDelta("text_delta", `more ${i} `);
      await growReply(harness, 600 + i * 200);
      expect(harness.layout.scrollTop).toBe(200);
    }

    expect(harness.view.container.querySelector(".scroll-to-bottom")).not.toBeNull();
  });

  it("resumes following when the user scrolls back to the bottom", async () => {
    harness = await mount();
    await startReply();
    await growReply(harness, 600);

    await act(async () => {
      harness.layout.userScrollTo(120);
    });
    expect(harness.layout.atBottom()).toBe(false);

    await act(async () => {
      harness.layout.userScrollTo(harness.layout.maxScroll);
    });

    await streamDelta("text_delta", "after returning ");
    await growReply(harness, 1200);
    expect(harness.layout.atBottom()).toBe(true);
  });

  it("does not drag a reading user to the bottom when a finished reply collapses", async () => {
    harness = await mount();
    await startReply();
    await streamDelta("reasoning_delta", "long reasoning ");
    await streamDelta("text_delta", "the answer ");
    // A tall reply: mostly the expanded reasoning block.
    await growReply(harness, 1400);

    // Reader sits far enough up that the upcoming shrink still leaves their
    // position within range — the common case when reading a long reply.
    await act(async () => {
      harness.layout.userScrollTo(harness.layout.maxScroll - 600);
    });
    const reading = harness.layout.scrollTop;
    expect(harness.layout.atBottom()).toBe(false);

    // Finishing collapses the reasoning block, so the reply gets shorter and
    // the browser clamps `scrollTop`. That clamp is what used to fling the
    // reader to the end of the chat.
    await act(async () => {
      emit({
        type: "done",
        message: {
          ...message("a1", "assistant", 101),
          reasoning: "long reasoning ",
          content: "the answer ",
        },
      });
      finishStream();
    });
    await growReply(harness, 1000);

    expect(harness.layout.scrollTop).toBe(reading);
    expect(harness.layout.atBottom()).toBe(false);
  });

  it("keeps a collapsing reply in view when it shrinks past the reader's position", async () => {
    harness = await mount();
    await startReply();
    await streamDelta("reasoning_delta", "very long reasoning ");
    await streamDelta("text_delta", "the answer ");
    await growReply(harness, 2000);

    // This time the reader is close to the end, so the collapse removes more
    // height than there is room below them. Their exact spot cannot survive —
    // it is inside the text being collapsed away — but they must land on the
    // reply itself rather than being dumped at the bottom of the chat.
    await act(async () => {
      harness.layout.userScrollTo(harness.layout.maxScroll - 300);
    });
    expect(harness.layout.atBottom()).toBe(false);

    await act(async () => {
      emit({
        type: "done",
        message: {
          ...message("a1", "assistant", 101),
          reasoning: "very long reasoning ",
          content: "the answer ",
        },
      });
      finishStream();
    });
    await growReply(harness, 800);

    const reply = harness.inner.lastElementChild as HTMLElement;
    expect(harness.layout.atBottom()).toBe(false);
    expect(harness.layout.scrollTop).toBe(reply.offsetTop);
  });

  it("stops following on the upward gesture itself, not on its scroll event", async () => {
    harness = await mount();
    await startReply();
    await streamDelta("text_delta", "output ");
    await growReply(harness, 900);

    // The reader scrolls up, but the browser has not dispatched `scroll` yet.
    // A reply finishing (or another delta) in this window must not drag the
    // view back down on the strength of a stale "still at the bottom" reading.
    await act(async () => {
      harness.layout.userScrollToDeferred(150);
    });

    await streamDelta("text_delta", "more output ");
    await growReply(harness, 1400);
    expect(harness.layout.scrollTop).toBe(150);

    await act(async () => {
      emit({ type: "done", message: { ...message("a1", "assistant", 101) } });
      finishStream();
    });
    expect(harness.layout.atBottom()).toBe(false);

    // The delayed scroll event finally lands and must agree.
    await act(async () => {
      harness.layout.flushScroll();
    });
    expect(harness.layout.scrollTop).toBe(150);
  });

  it("follows again when a new message is sent after reading history", async () => {
    harness = await mount();

    // Reader scrolls up into the history, then asks something new. Sending is
    // an explicit "show me this reply", so following has to come back on.
    await act(async () => {
      harness.layout.userScrollTo(0);
    });
    expect(harness.layout.atBottom()).toBe(false);

    await send(harness, "a new question");
    await startReply();
    await streamDelta("reasoning_delta", "thinking about it ");
    await growReply(harness, 900);

    expect(harness.layout.atBottom()).toBe(true);
  });
});
