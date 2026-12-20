/**
 * BLUEISH 版: 再開の時刻を「12/26(金) 22:00」のように曜日つきで書く。
 * 時刻はこの PC の時間帯（日本の PC なら JST）で出す。
 */

const PARTS_FMT = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric",
  day: "numeric",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

function parse(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** 「12/26(金) 22:00」。読めない・無い時は null */
export function formatWeekdayTime(
  iso: string | null | undefined,
): string | null {
  const date = parse(iso);
  if (!date) return null;
  const parts: Record<string, string> = {};
  for (const part of PARTS_FMT.formatToParts(date))
    parts[part.type] = part.value;
  return `${parts.month}/${parts.day}(${parts.weekday}) ${parts.hour}:${parts.minute}`;
}

const WEEKDAY_FMT = new Intl.DateTimeFormat("ja-JP", { weekday: "short" });
const TIME_FMT = new Intl.DateTimeFormat("ja-JP", {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});
const MONTH_DAY_FMT = new Intl.DateTimeFormat("ja-JP", {
  month: "numeric",
  day: "numeric",
});

/** カードの再開の欄: 「金 22:00」（週の上限は 7 日以内に戻るので曜日で一意に決まる） */
export function formatCardReset(iso: string | null | undefined): string | null {
  const date = parse(iso);
  if (!date) return null;
  return `${WEEKDAY_FMT.format(date)} ${TIME_FMT.format(date)}`;
}

/** 一覧の再開の欄: 「金曜 22:00」 */
export function formatWeekdayFirst(
  iso: string | null | undefined,
): string | null {
  const date = parse(iso);
  if (!date) return null;
  return `${WEEKDAY_FMT.format(date)}曜 ${TIME_FMT.format(date)}`;
}

/** 「12/26」 */
export function formatMonthDay(iso: string | null | undefined): string | null {
  const date = parse(iso);
  return date ? MONTH_DAY_FMT.format(date) : null;
}

/** 「あと 5日20時間」「あと 3時間10分」「あと 12分」。過ぎていれば null */
export function formatRemaining(
  iso: string | null | undefined,
  now = Date.now(),
): string | null {
  const date = parse(iso);
  if (!date) return null;
  const minutes = Math.floor((date.getTime() - now) / 60_000);
  if (!(minutes > 0)) return null;
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return `あと ${days}日${hours}時間`;
  if (hours > 0) return `あと ${hours}時間${mins}分`;
  return `あと ${mins}分`;
}

/** 「3分前」「2時間前」「4日前」 */
export function formatAgo(
  ms: number | null | undefined,
  now = Date.now(),
): string | null {
  if (ms == null || !Number.isFinite(ms)) return null;
  const minutes = Math.max(0, Math.floor((now - ms) / 60_000));
  if (minutes < 1) return "たった今";
  if (minutes < 60) return `${minutes}分前`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}時間前`;
  return `${Math.floor(hours / 24)}日前`;
}

export function isPast(
  iso: string | null | undefined,
  now = Date.now(),
): boolean {
  const date = parse(iso);
  return date !== null && date.getTime() <= now;
}
