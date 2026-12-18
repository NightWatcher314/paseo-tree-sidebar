import { parseTimestampMs } from "./sidebar-logic";

export interface SessionTime {
  readonly short: string;
  readonly full: string;
}

export function activityMinute(activity: string, created: string, historyMs?: number): number {
  const ms = historyMs || parseTimestampMs(activity) || parseTimestampMs(created);
  return Math.floor(ms / 60_000) * 60_000;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Device-local calendar dates. A day across a DST boundary can span 23 or 25 hours. */
export function formatSessionTime(ms: number, now: Date, yesterday: string): SessionTime {
  const d = new Date(ms);
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const today = day.getTime();
  const prior = day.setDate(day.getDate() - 1);
  const hhmm = pad(d.getHours()) + ":" + pad(d.getMinutes());
  const month = pad(d.getMonth() + 1);
  const date = pad(d.getDate());
  const year = d.getFullYear();
  const full = year + "-" + month + "-" + date + " " + hhmm;
  if (ms >= today && d.toDateString() === now.toDateString()) return { short: hhmm, full };
  if (ms >= prior && ms < today) return { short: yesterday, full };
  const prefix = year === now.getFullYear() ? "" : pad(year % 100) + "/";
  return { short: prefix + month + "/" + date, full };
}

/** Only chats in the workspace contribute. Cross-workspace shortcuts have their own timestamp. */
export function sessionTimes(
  groups: readonly { key: string; items: readonly { key: string }[] }[],
  owners: ReadonlyMap<string, string>,
  now: Date,
  yesterday: string,
): ReadonlyMap<string, SessionTime> {
  const times = new Map<string, SessionTime>();
  const newest = new Map<string, number>();
  for (const { key, items } of groups) {
    const ms = Number(key);
    if (!ms) continue;
    const time = formatSessionTime(ms, now, yesterday);
    for (const chat of items) {
      times.set(chat.key, time);
      const workspace = owners.get(chat.key);
      if (workspace && ms > (newest.get(workspace) ?? 0)) {
        newest.set(workspace, ms);
        times.set(workspace, time);
      }
    }
  }
  return times;
}
