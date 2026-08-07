import { describe, expect, it } from "vitest";

import type { Session } from "../types";
import { formatMessageTime, groupSessionsByDate, sessionGroupKey } from "./time";

const NOW = new Date("2026-08-05T14:30:00").getTime();
const DAY = 24 * 60 * 60 * 1000;

function session(
  id: string,
  lastUserMessageAt: number,
  updatedAt = lastUserMessageAt,
): Session {
  return {
    id,
    title: id,
    web_search_enabled: false,
    model: "deepseek-v4-flash",
    reasoning_effort: "high",
    system_prompt: "",
    created_at: lastUserMessageAt,
    updated_at: updatedAt,
    last_user_message_at: lastUserMessageAt,
  };
}

describe("sessionGroupKey", () => {
  it("buckets by local calendar day, not rolling 24h windows", () => {
    const justAfterMidnight = new Date("2026-08-05T00:05:00").getTime();
    const justBeforeMidnight = new Date("2026-08-04T23:55:00").getTime();
    expect(sessionGroupKey(justAfterMidnight, NOW)).toBe("today");
    // Only ten minutes earlier, but a different calendar day.
    expect(sessionGroupKey(justBeforeMidnight, NOW)).toBe("yesterday");
  });

  it("covers the current instant and the recent week", () => {
    expect(sessionGroupKey(NOW, NOW)).toBe("today");
    expect(sessionGroupKey(NOW - 3 * DAY, NOW)).toBe("week");
    expect(sessionGroupKey(NOW - 6 * DAY, NOW)).toBe("week");
  });

  it("treats anything older than the week window as earlier", () => {
    expect(sessionGroupKey(NOW - 7 * DAY, NOW)).toBe("earlier");
    expect(sessionGroupKey(NOW - 400 * DAY, NOW)).toBe("earlier");
  });
});

describe("groupSessionsByDate", () => {
  it("returns an empty array for no sessions", () => {
    expect(groupSessionsByDate([], NOW)).toEqual([]);
  });

  it("drops empty groups and keeps the fixed group order", () => {
    const groups = groupSessionsByDate(
      [session("a", NOW), session("b", NOW - 8 * DAY), session("c", NOW - 2 * DAY)],
      NOW,
    );
    expect(groups.map((group) => group.key)).toEqual(["today", "week", "earlier"]);
    expect(groups[0].sessions.map((s) => s.id)).toEqual(["a"]);
    expect(groups[1].sessions.map((s) => s.id)).toEqual(["c"]);
    expect(groups[2].sessions.map((s) => s.id)).toEqual(["b"]);
  });

  it("puts everything in one group when all sessions are old", () => {
    const groups = groupSessionsByDate(
      [session("a", NOW - 30 * DAY), session("b", NOW - 90 * DAY)],
      NOW,
    );
    expect(groups).toHaveLength(1);
    expect(groups[0].key).toBe("earlier");
    expect(groups[0].sessions.map((s) => s.id)).toEqual(["a", "b"]);
  });

  it("preserves the incoming order inside a group", () => {
    const groups = groupSessionsByDate(
      [session("newer", NOW), session("older", NOW - 60 * 1000)],
      NOW,
    );
    expect(groups[0].sessions.map((s) => s.id)).toEqual(["newer", "older"]);
  });

  it("sorts by the user's last message instead of session updated_at", () => {
    const groups = groupSessionsByDate(
      [
        // Old user message, but the session was updated just now by a reply.
        session("old-user-message", NOW - 60 * 60 * 1000, NOW),
        // Newer user message, even though its session metadata is older.
        session("new-user-message", NOW - 10 * 60 * 1000, NOW - 2 * 60 * 60 * 1000),
      ],
      NOW,
    );
    expect(groups[0].sessions.map((s) => s.id)).toEqual([
      "new-user-message",
      "old-user-message",
    ]);
  });

  it("groups by the user's last message, not assistant activity", () => {
    const groups = groupSessionsByDate(
      [session("user-yesterday", NOW - 24 * 60 * 60 * 1000, NOW)],
      NOW,
    );
    expect(groups.map((group) => group.key)).toEqual(["yesterday"]);
  });
});

describe("formatMessageTime", () => {
  it("shows only the clock time for today", () => {
    const formatted = formatMessageTime(new Date("2026-08-05T09:07:00").getTime(), "en", NOW);
    expect(formatted).toMatch(/9|09/);
    expect(formatted).toMatch(/07/);
    expect(formatted).not.toMatch(/Aug/);
  });

  it("includes the date for older messages", () => {
    const formatted = formatMessageTime(new Date("2026-07-30T09:07:00").getTime(), "en", NOW);
    expect(formatted).toMatch(/Jul/);
  });

  it("formats using the requested locale", () => {
    const zh = formatMessageTime(new Date("2026-07-30T09:07:00").getTime(), "zh-CN", NOW);
    expect(zh).toMatch(/7月|7\/30/);
  });

  it("returns an empty string for missing timestamps", () => {
    expect(formatMessageTime(0, "en", NOW)).toBe("");
    expect(formatMessageTime(Number.NaN, "en", NOW)).toBe("");
  });
});
