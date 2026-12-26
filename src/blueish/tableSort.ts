/**
 * BLUEISH 版: 「PC とアカウント」の 2 つの表の並べ替え。
 * 見出しを押すたびに 昇順 → 降順 → 基本の順。選んだ並びはこの PC に残す。
 */
import { useState } from "react";
import type { AccountRow, PcRow } from "./pcStatus";
import { compareNames } from "./names";
import { isPast } from "./time";

export type SortDir = "asc" | "desc";

export interface TableSort<K extends string> {
  key: K;
  dir: SortDir;
}

export interface SortColumn<K extends string> {
  key: K;
  label: string;
}

/** 並べ替えに使う値。null は「—」の行で、どちら向きでも末尾に置く */
type SortValue = string | number | null;

/** 同じ見出しを押すたびに 昇順 → 降順 → 基本の順（null）。別の見出しは昇順から */
export function nextSort<K extends string>(
  current: TableSort<K> | null,
  key: K,
): TableSort<K> | null {
  if (current?.key !== key) return { key, dir: "asc" };
  return current.dir === "asc" ? { key, dir: "desc" } : null;
}

/** 値の順に並べる。同じ値どうしは、どちら向きでも元の順（基本の順）のまま */
export function sortRows<T>(
  rows: T[],
  valueOf: (row: T) => SortValue,
  dir: SortDir,
): T[] {
  const sign = dir === "asc" ? 1 : -1;
  return rows
    .map((row) => ({ row, value: valueOf(row) }))
    .sort((a, b) => {
      if (a.value === null || b.value === null)
        return Number(a.value === null) - Number(b.value === null);
      if (typeof a.value === "string" || typeof b.value === "string")
        return sign * compareNames(String(a.value), String(b.value));
      return sign * (a.value - b.value);
    })
    .map(({ row }) => row);
}

function time(iso: string | null | undefined): number | null {
  const at = Date.parse(iso ?? "");
  return Number.isNaN(at) ? null : at;
}

/** 「3分前」の表示に合わせ、経った時間の短い順を昇順にする */
function elapsed(at: number | null): number | null {
  return at === null ? null : -at;
}

export type PcSortKey =
  | "pc"
  | "account"
  | "weekly"
  | "reset"
  | "credits"
  | "updated";

export const PC_COLUMNS: SortColumn<PcSortKey>[] = [
  { key: "pc", label: "PC" },
  { key: "account", label: "使用中のアカウント" },
  { key: "weekly", label: "週の使用率" },
  { key: "reset", label: "週の再開" },
  { key: "credits", label: "リセット券" },
  { key: "updated", label: "最終更新" },
];

export function pcSortValue(row: PcRow, key: PcSortKey, now: number) {
  // 再開の時刻を過ぎていれば、表示と同じく 0%・復活済み（いちばん早い）
  const passed = isPast(row.current?.weeklyResetsAt, now);
  switch (key) {
    case "pc":
      return row.label ?? row.pc;
    case "account":
      return row.currentLabel;
    case "weekly":
      return passed ? 0 : (row.current?.weeklyPct ?? null);
    case "reset":
      return passed ? 0 : time(row.current?.weeklyResetsAt);
    case "credits":
      return row.resetCredits ?? null;
    case "updated":
      return elapsed(row.updatedAt);
  }
}

export type AccountSortKey =
  | "account"
  | "state"
  | "switch"
  | "usedBy"
  | "weekly"
  | "reset"
  | "session"
  | "credits"
  | "queried";

export const ACCOUNT_COLUMNS: SortColumn<AccountSortKey>[] = [
  { key: "account", label: "アカウント" },
  { key: "state", label: "状態" },
  { key: "switch", label: "この PC で" },
  { key: "usedBy", label: "使っている PC" },
  { key: "weekly", label: "週の使用率" },
  { key: "reset", label: "週の再開" },
  { key: "session", label: "5時間枠" },
  { key: "credits", label: "リセット券" },
  { key: "queried", label: "取得" },
];

export function accountSortValue(
  row: AccountRow,
  key: AccountSortKey,
  /** 「この PC で」の並びに要るもの（切り替えを出さない時は null） */
  switching: {
    thisPc: string;
    currentAccount: string | null;
    registered: Set<string>;
  } | null,
  display: (pc: string) => string,
): SortValue {
  switch (key) {
    case "account":
      return row.label;
    case "state":
      if (row.state === "available") return 0;
      if (row.state === "limited") return row.nearlyLimited ? 1 : 2;
      return null;
    case "switch":
      // 使用中 → すぐ切り替えられる → ログインすれば使える → 上限
      if (!switching) return null;
      if (row.id === switching.currentAccount) return 0;
      if (row.state === "limited") return 3;
      return switching.registered.has(row.id) &&
        !row.reauthOn.includes(switching.thisPc)
        ? 1
        : 2;
    case "usedBy":
      return row.usedBy.length > 0 ? row.usedBy.map(display).join(" ") : null;
    case "weekly":
      return row.weeklyPct;
    case "reset":
      return row.weeklyResetPassed ? 0 : time(row.weeklyResetsAt);
    case "session":
      return row.sessionPct;
    case "credits":
      return row.resetCredits;
    case "queried":
      return elapsed(row.queriedAt);
  }
}

const STORAGE_PREFIX = "blueish.pc-status.sort.";

function readSort<K extends string>(
  table: string,
  columns: SortColumn<K>[],
): TableSort<K> | null {
  try {
    const saved: unknown = JSON.parse(
      localStorage.getItem(STORAGE_PREFIX + table) ?? "null",
    );
    if (!saved || typeof saved !== "object") return null;
    const { key, dir } = saved as { key?: unknown; dir?: unknown };
    // 列が無くなった・壊れている時は基本の順に戻す
    const column = columns.find((item) => item.key === key);
    if (!column || (dir !== "asc" && dir !== "desc")) return null;
    return { key: column.key, dir };
  } catch {
    return null;
  }
}

/** 表ごとの並び。選んだ並びは localStorage に残し、アプリを開き直しても同じ並びで出す */
export function useTableSort<K extends string>(
  table: string,
  columns: SortColumn<K>[],
) {
  const [sort, setSort] = useState(() => readSort(table, columns));
  const change = (next: TableSort<K> | null) => {
    setSort(next);
    try {
      if (next)
        localStorage.setItem(STORAGE_PREFIX + table, JSON.stringify(next));
      else localStorage.removeItem(STORAGE_PREFIX + table);
    } catch {
      // 残せなくても、今の並べ替えはできる
    }
  };
  return {
    sort,
    toggle: (key: K) => change(nextSort(sort, key)),
    reset: () => change(null),
  };
}
