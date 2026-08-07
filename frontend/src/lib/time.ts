import type { Session } from "../types";

export type SessionGroupKey = "today" | "yesterday" | "week" | "earlier";

export interface SessionGroup {
  key: SessionGroupKey;
  sessions: Session[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

const GROUP_ORDER: readonly SessionGroupKey[] = ["today", "yesterday", "week", "earlier"];

export const SESSION_GROUP_LABELS: Record<SessionGroupKey, string> = {
  today: "sidebar.groupToday",
  yesterday: "sidebar.groupYesterday",
  week: "sidebar.groupWeek",
  earlier: "sidebar.groupEarlier",
};

function startOfDay(timestamp: number): number {
  const date = new Date(timestamp);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/** Buckets a timestamp relative to local calendar days, not fixed 24h windows. */
export function sessionGroupKey(updatedAt: number, now: number): SessionGroupKey {
  const todayStart = startOfDay(now);
  if (updatedAt >= todayStart) return "today";
  if (updatedAt >= todayStart - DAY_MS) return "yesterday";
  if (updatedAt >= todayStart - 6 * DAY_MS) return "week";
  return "earlier";
}

/**
 * Sorts sessions by the user's most recent message, newest first. Sessions
 * without user messages use their creation time, so a freshly created chat
 * still rises to the top.
 */
export function sortSessionsByLastUserMessage(sessions: Session[]): Session[] {
  return [...sessions].sort(
    (a, b) =>
      b.last_user_message_at - a.last_user_message_at ||
      b.created_at - a.created_at,
  );
}

/**
 * Groups sessions for the sidebar. Sessions are sorted by the user's most
 * recent message and grouped by that same timestamp; empty groups are dropped.
 */
export function groupSessionsByDate(sessions: Session[], now: number): SessionGroup[] {
  const buckets = new Map<SessionGroupKey, Session[]>();
  for (const session of sortSessionsByLastUserMessage(sessions)) {
    const key = sessionGroupKey(session.last_user_message_at, now);
    const bucket = buckets.get(key);
    if (bucket) {
      bucket.push(session);
    } else {
      buckets.set(key, [session]);
    }
  }
  return GROUP_ORDER.filter((key) => buckets.has(key)).map((key) => ({
    key,
    sessions: buckets.get(key) as Session[],
  }));
}

/**
 * Formats a message timestamp (epoch milliseconds): time only for today,
 * date + time otherwise.
 */
export function formatMessageTime(timestamp: number, locale: string, now = Date.now()): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return "";
  const date = new Date(timestamp);
  const sameDay = startOfDay(timestamp) === startOfDay(now);
  const options: Intl.DateTimeFormatOptions = sameDay
    ? { hour: "2-digit", minute: "2-digit" }
    : { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" };
  try {
    return new Intl.DateTimeFormat(locale, options).format(date);
  } catch {
    return new Intl.DateTimeFormat(undefined, options).format(date);
  }
}
