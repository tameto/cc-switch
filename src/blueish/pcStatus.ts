/**
 * BLUEISH 版: 全 PC の Claude Code の状況（Rust の `pc_status_sync`）と、画面に出す形への組み替え。
 */
import { invoke } from "@tauri-apps/api/core";
import { isPast } from "./time";

export interface AccountUsage {
  /** `accountUuid:organizationUuid` */
  id: string;
  email?: string | null;
  plan?: string | null;
  weeklyPct?: number | null;
  weeklyResetsAt?: string | null;
  sessionPct?: number | null;
  sessionResetsAt?: string | null;
  /** リセット券の残り。null は取れていない（0 枚とは別） */
  resetCredits?: number | null;
  requiresReauth: boolean;
  queriedAt?: number | null;
}

export interface PcStatus {
  pc: string;
  updatedAt: number;
  appVersion: string;
  currentAccount?: string | null;
  accounts: AccountUsage[];
}

export interface PcStatusBoard {
  thisPc: string;
  repo: string;
  pcs: PcStatus[];
  published: boolean;
  error?: string | null;
}

export const pcStatusApi = {
  sync: (): Promise<PcStatusBoard> => invoke("pc_status_sync"),
};

/** 書き出しが止まっているとみなす時間（各 PC は変化が無くても 30 分ごとに書く） */
export const STALE_AFTER_MS = 90 * 60 * 1000;

export type AccountState = "available" | "limited" | "unknown";

export interface AccountRow {
  id: string;
  label: string;
  plan?: string | null;
  /** 今このアカウントでログインしている PC */
  usedBy: string[];
  /** このアカウントが登録されている PC */
  registeredOn: string[];
  /** 再ログインが要る PC */
  reauthOn: string[];
  /** 再開の時刻を過ぎていれば 0 として扱った値 */
  weeklyPct: number | null;
  weeklyResetsAt: string | null;
  weeklyResetPassed: boolean;
  sessionPct: number | null;
  sessionResetsAt: string | null;
  resetCredits: number | null;
  queriedAt: number | null;
  /** 使用率を取った PC */
  source: string | null;
  state: AccountState;
  /** limited の時、使えるようになる時刻 */
  availableAt: string | null;
}

export function accountLabel(id: string, email?: string | null): string {
  return email || `Claude (${id.slice(0, 6)})`;
}

function effective(
  pct: number | null | undefined,
  resetsAt: string | null | undefined,
  now: number,
): { pct: number | null; passed: boolean } {
  if (pct == null || !Number.isFinite(pct)) return { pct: null, passed: false };
  if (isPast(resetsAt, now)) return { pct: 0, passed: true };
  return { pct, passed: false };
}

/** PC ごとの一覧をアカウントごとに組み替える。同じアカウントは一番新しく取った使用率を使う。 */
export function buildAccountRows(
  board: PcStatusBoard,
  now = Date.now(),
): AccountRow[] {
  type Pick = { usage: AccountUsage; pc: string };
  const latest = new Map<string, Pick>();
  const registered = new Map<string, Set<string>>();
  const reauth = new Map<string, Set<string>>();
  const usedBy = new Map<string, Set<string>>();

  for (const pc of board.pcs) {
    if (pc.currentAccount) {
      if (!usedBy.has(pc.currentAccount))
        usedBy.set(pc.currentAccount, new Set());
      usedBy.get(pc.currentAccount)!.add(pc.pc);
    }
    for (const usage of pc.accounts) {
      if (!registered.has(usage.id)) registered.set(usage.id, new Set());
      registered.get(usage.id)!.add(pc.pc);
      if (usage.requiresReauth) {
        if (!reauth.has(usage.id)) reauth.set(usage.id, new Set());
        reauth.get(usage.id)!.add(pc.pc);
      }
      const current = latest.get(usage.id);
      const hasUsage = usage.weeklyPct != null;
      const currentHasUsage = current?.usage.weeklyPct != null;
      if (
        !current ||
        (hasUsage && !currentHasUsage) ||
        (hasUsage === currentHasUsage &&
          (usage.queriedAt ?? 0) > (current.usage.queriedAt ?? 0))
      ) {
        latest.set(usage.id, { usage, pc: pc.pc });
      }
    }
  }

  const rows: AccountRow[] = [];
  for (const [id, { usage, pc }] of latest) {
    const weekly = effective(usage.weeklyPct, usage.weeklyResetsAt, now);
    const session = effective(usage.sessionPct, usage.sessionResetsAt, now);
    let state: AccountState = "unknown";
    let availableAt: string | null = null;
    if (weekly.pct != null) {
      if (weekly.pct >= 100) {
        state = "limited";
        availableAt = usage.weeklyResetsAt ?? null;
      } else if (session.pct != null && session.pct >= 100) {
        state = "limited";
        availableAt = usage.sessionResetsAt ?? null;
      } else {
        state = "available";
      }
    }
    rows.push({
      id,
      label: accountLabel(id, usage.email),
      plan: usage.plan,
      usedBy: [...(usedBy.get(id) ?? [])].sort(),
      registeredOn: [...(registered.get(id) ?? [])].sort(),
      reauthOn: [...(reauth.get(id) ?? [])].sort(),
      weeklyPct: weekly.pct,
      weeklyResetsAt: weekly.passed ? null : (usage.weeklyResetsAt ?? null),
      weeklyResetPassed: weekly.passed,
      sessionPct: session.pct,
      sessionResetsAt: session.passed ? null : (usage.sessionResetsAt ?? null),
      resetCredits: usage.resetCredits ?? null,
      queriedAt: usage.queriedAt ?? null,
      source: pc,
      state,
      availableAt,
    });
  }

  // 使える → 上限（早く戻る順）→ 不明。使える同士は空きの多い順
  const order: Record<AccountState, number> = {
    available: 0,
    limited: 1,
    unknown: 2,
  };
  rows.sort((a, b) => {
    if (order[a.state] !== order[b.state])
      return order[a.state] - order[b.state];
    if (a.state === "available") return (a.weeklyPct ?? 0) - (b.weeklyPct ?? 0);
    if (a.state === "limited") {
      return (
        Date.parse(a.availableAt ?? "") - Date.parse(b.availableAt ?? "") || 0
      );
    }
    return a.label.localeCompare(b.label);
  });
  return rows;
}

export interface PcRow {
  pc: string;
  isThisPc: boolean;
  updatedAt: number;
  stale: boolean;
  appVersion: string;
  currentAccount: string | null;
  currentLabel: string | null;
  current: AccountUsage | null;
  accountCount: number;
}

export function buildPcRows(board: PcStatusBoard, now = Date.now()): PcRow[] {
  return board.pcs
    .map((pc) => {
      const current =
        pc.accounts.find((account) => account.id === pc.currentAccount) ?? null;
      return {
        pc: pc.pc,
        isThisPc: pc.pc === board.thisPc,
        updatedAt: pc.updatedAt,
        stale: now - pc.updatedAt > STALE_AFTER_MS,
        appVersion: pc.appVersion,
        currentAccount: pc.currentAccount ?? null,
        currentLabel: pc.currentAccount
          ? accountLabel(pc.currentAccount, current?.email)
          : null,
        current,
        accountCount: pc.accounts.length,
      };
    })
    .sort(
      (a, b) =>
        Number(b.isThisPc) - Number(a.isThisPc) || a.pc.localeCompare(b.pc),
    );
}
