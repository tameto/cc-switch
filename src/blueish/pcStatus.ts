/**
 * BLUEISH 版: 全 PC の Claude Code の状況（Rust の `pc_status_sync`）と、画面に出す形への組み替え。
 */
import { invoke } from "@tauri-apps/api/core";
import { compareNames } from "./names";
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
  /** リセット券のうち一番早い期限。前の版の PC の書き出しには無い */
  resetCreditsExpiresAt?: string | null;
  /** リセット券を取った時刻（使用率の取得とは別） */
  resetCreditsAt?: number | null;
  requiresReauth: boolean;
  queriedAt?: number | null;
}

export interface PcStatus {
  pc: string;
  updatedAt: number;
  appVersion: string;
  currentAccount?: string | null;
  accounts: AccountUsage[];
  /** この PC の Tailscale の名前（DNS 名の先頭） */
  tailnetName?: string | null;
}

/** Tailscale に見える 1 台（アカウントは分からない） */
export interface TailnetPc {
  name: string;
  displayName: string;
  os?: string | null;
  online: boolean;
  isSelf: boolean;
  lastSeen?: string | null;
}

export interface PcStatusBoard {
  thisPc: string;
  repo: string;
  pcs: PcStatus[];
  published: boolean;
  error?: string | null;
  /** Tailscale に見える PC。Tailscale が無い時は空 */
  tailnet?: TailnetPc[];
  /** PC の名前 → 人が付けたラベル（全 PC で共有） */
  labels?: Record<string, string>;
}

export const PC_STATUS_QUERY_KEY = ["blueish", "pc-status"] as const;

export const pcStatusApi = {
  sync: (): Promise<PcStatusBoard> => invoke("pc_status_sync"),
  /** 空のラベルで外す。全 PC の共有に書く */
  setLabel: (pc: string, label: string): Promise<Record<string, string>> =>
    invoke("pc_status_set_label", { pc, label }),
  /** 長く更新の無い PC を外す（全 PC の一覧から消える）。updatedAt から書き直されていれば断る */
  remove: (pc: string, updatedAt: number): Promise<void> =>
    invoke("pc_status_remove", { pc, updatedAt }),
};

/** 書き出しが止まっているとみなす時間（各 PC は変化が無くても 30 分ごとに書く。Rust の `STALE_MS` と同じ） */
export const STALE_AFTER_MS = 90 * 60 * 1000;

export type AccountState = "available" | "limited" | "unknown";

/** 週・5時間枠の使用率がこれ以上なら、残りがほぼ無いとみて上限と同じに扱う（99% で「使える」と出さない） */
export const NEARLY_LIMITED_AT_PCT = 95;

export interface AccountRow {
  id: string;
  label: string;
  /** 分からない時は null（label は代わりの名前になる） */
  email?: string | null;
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
  /** リセット券のうち一番早い期限 */
  resetCreditsExpiresAt?: string | null;
  queriedAt: number | null;
  /** 使用率を取った PC */
  source: string | null;
  state: AccountState;
  /** limited の時、使えるようになる時刻 */
  availableAt: string | null;
  /** limited のうち、100% にはまだ達していない（ほぼ上限） */
  nearlyLimited: boolean;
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

/**
 * リセット券は、券を読めた PC のうち一番新しく取った値を使う。
 * 使用率の新しい PC（前の版など）が券を読めていないことがあるため、使用率とは別に選ぶ。
 */
function latestResetCredits(
  board: PcStatusBoard,
  id: string,
  now: number,
): { left: number | null; expiresAt: string | null } {
  const at = (usage: AccountUsage) =>
    usage.resetCreditsAt ?? usage.queriedAt ?? 0;
  let best: AccountUsage | null = null;
  for (const pc of board.pcs) {
    for (const usage of pc.accounts) {
      if (usage.id !== id || usage.resetCredits == null) continue;
      if (!best || at(usage) > at(best)) best = usage;
    }
  }
  // 一番早い期限が過ぎた値は、残りが何枚か分からない
  if (!best || isPast(best.resetCreditsExpiresAt, now))
    return { left: null, expiresAt: null };
  return {
    left: best.resetCredits ?? null,
    expiresAt: best.resetCreditsExpiresAt ?? null,
  };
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
    const resets = latestResetCredits(board, id, now);
    let state: AccountState = "unknown";
    let availableAt: string | null = null;
    let nearlyLimited = false;
    if (weekly.pct != null) {
      if (weekly.pct >= NEARLY_LIMITED_AT_PCT) {
        state = "limited";
        availableAt = usage.weeklyResetsAt ?? null;
        nearlyLimited = weekly.pct < 100;
      } else if (session.pct != null && session.pct >= NEARLY_LIMITED_AT_PCT) {
        state = "limited";
        availableAt = usage.sessionResetsAt ?? null;
        nearlyLimited = session.pct < 100;
      } else {
        state = "available";
      }
    }
    rows.push({
      id,
      label: accountLabel(id, usage.email),
      email: usage.email || null,
      plan: usage.plan,
      usedBy: [...(usedBy.get(id) ?? [])].sort(),
      registeredOn: [...(registered.get(id) ?? [])].sort(),
      reauthOn: [...(reauth.get(id) ?? [])].sort(),
      weeklyPct: weekly.pct,
      weeklyResetsAt: weekly.passed ? null : (usage.weeklyResetsAt ?? null),
      weeklyResetPassed: weekly.passed,
      sessionPct: session.pct,
      sessionResetsAt: session.passed ? null : (usage.sessionResetsAt ?? null),
      resetCredits: resets.left,
      resetCreditsExpiresAt: resets.expiresAt,
      queriedAt: usage.queriedAt ?? null,
      source: pc,
      state,
      availableAt,
      nearlyLimited,
    });
  }

  // 切り替え先を探す順: この PC で使用中 → 使えて空いている → 使えるがほかの PC が使用中
  // → 上限（早く戻る順）→ 不明。使える同士は週の使用率の低い順
  const current = board.pcs.find(
    (pc) => pc.pc === board.thisPc,
  )?.currentAccount;
  const rank = (row: AccountRow) => {
    if (row.id === current) return 0;
    if (row.state === "available") return row.usedBy.length === 0 ? 1 : 2;
    return row.state === "limited" ? 3 : 4;
  };
  // 再開の時刻が分からない上限は、上限の中の最後
  const resumesAt = (row: AccountRow) => {
    const at = Date.parse(row.availableAt ?? "");
    return Number.isNaN(at) ? Number.MAX_SAFE_INTEGER : at;
  };
  rows.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      (a.state === "limited"
        ? resumesAt(a) - resumesAt(b)
        : (a.weeklyPct ?? 0) - (b.weeklyPct ?? 0)) ||
      compareNames(a.label, b.label),
  );
  return rows;
}

export interface PcRow {
  pc: string;
  /** ラベルを付ける時の名前（Tailscale の名前があればそれ、無ければ PC 名） */
  labelKey: string;
  /** 人が付けたラベル */
  label: string | null;
  /** Tailscale の機器名（PC 名と違う時に添える） */
  displayName: string | null;
  isThisPc: boolean;
  /** Tailscale で見たオンラインかどうか。Tailscale に無い PC は null */
  online: boolean | null;
  /** Tailscale には居るが、アプリの書き出しが無い（アカウント不明） */
  noApp: boolean;
  updatedAt: number | null;
  stale: boolean;
  appVersion: string | null;
  currentAccount: string | null;
  currentLabel: string | null;
  current: AccountUsage | null;
  /** 使用中のアカウントのリセット券（全 PC の分から） */
  resetCredits?: number | null;
  resetCreditsExpiresAt?: string | null;
  accountCount: number;
}

/**
 * 書き出しが止まっているのに、オフラインとも分からない（アプリが止まっているかも）。
 * オフラインと分かっている PC は、ノートを閉じただけなので含めない
 */
export function appSeemsStopped(row: PcRow): boolean {
  return row.stale && row.online !== false;
}

function sameName(a: string | null | undefined, b: string | null | undefined) {
  return Boolean(a && b && a.trim().toLowerCase() === b.trim().toLowerCase());
}

/** PC のラベル。PC 名か、その PC の Tailscale の名前に付いたもの */
export function labelFor(board: PcStatusBoard, pc: string): string | null {
  const labels = board.labels ?? {};
  if (labels[pc]) return labels[pc];
  const tailnetName = board.pcs.find((status) => status.pc === pc)?.tailnetName;
  return (tailnetName && labels[tailnetName]) || null;
}

/** 画面に出す PC の名前（ラベルがあればラベル） */
export function pcDisplay(board: PcStatusBoard, pc: string): string {
  return labelFor(board, pc) ?? pc;
}

/** そのアカウントを今使っている PC の表示名（カードのラベル用） */
export function pcsUsingAccount(
  board: PcStatusBoard | undefined,
  accountId: string | null | undefined,
): { pc: string; display: string; isThisPc: boolean }[] {
  if (!board || !accountId) return [];
  return board.pcs
    .filter((status) => status.currentAccount === accountId)
    .map((status) => ({
      pc: status.pc,
      display: pcDisplay(board, status.pc),
      isThisPc: status.pc === board.thisPc,
    }))
    .sort(
      (a, b) =>
        Number(b.isThisPc) - Number(a.isThisPc) ||
        a.display.localeCompare(b.display),
    );
}

/**
 * アカウントを探す。その PC の分を先に、無ければほかの PC の分のうち一番新しく取ったものを使う
 * （アプリにアカウントを登録していない PC でも、ほかの PC の登録から名前と使用率が引ける）
 */
function findAccount(
  board: PcStatusBoard,
  id: string | null | undefined,
  pc: string,
): AccountUsage | null {
  if (!id) return null;
  const own = board.pcs
    .find((status) => status.pc === pc)
    ?.accounts.find((account) => account.id === id);
  if (own) return own;
  let best: AccountUsage | null = null;
  for (const status of board.pcs) {
    for (const account of status.accounts) {
      if (account.id !== id) continue;
      if (!best || (account.queriedAt ?? 0) > (best.queriedAt ?? 0)) {
        best = account;
      }
    }
  }
  return best;
}

/**
 * PC ごとの行。アプリの書き出し（アカウントが分かる）と Tailscale の一覧（台数とオンライン）を
 * 突き合わせる。Tailscale の名前か PC 名が同じなら同じ PC とみなす。
 */
export function buildPcRows(board: PcStatusBoard, now = Date.now()): PcRow[] {
  const tailnet = board.tailnet ?? [];
  const matched = new Set<string>();
  const rows: PcRow[] = board.pcs.map((pc) => {
    const node =
      tailnet.find((t) => sameName(t.name, pc.tailnetName)) ??
      tailnet.find(
        (t) => sameName(t.name, pc.pc) || sameName(t.displayName, pc.pc),
      );
    if (node) matched.add(node.name);
    const labels = board.labels ?? {};
    const labelKey = node?.name ?? pc.pc;
    const current = findAccount(board, pc.currentAccount, pc.pc);
    const resets = pc.currentAccount
      ? latestResetCredits(board, pc.currentAccount, now)
      : null;
    return {
      pc: pc.pc,
      labelKey,
      label: labels[labelKey] ?? labels[pc.pc] ?? null,
      displayName:
        node && !sameName(node.displayName, pc.pc) ? node.displayName : null,
      isThisPc: pc.pc === board.thisPc,
      online: node ? node.online : null,
      noApp: false,
      updatedAt: pc.updatedAt,
      stale: now - pc.updatedAt > STALE_AFTER_MS,
      appVersion: pc.appVersion,
      currentAccount: pc.currentAccount ?? null,
      currentLabel: pc.currentAccount
        ? accountLabel(pc.currentAccount, current?.email)
        : null,
      current,
      resetCredits: resets?.left ?? null,
      resetCreditsExpiresAt: resets?.expiresAt ?? null,
      accountCount: pc.accounts.length,
    };
  });
  for (const node of tailnet) {
    if (matched.has(node.name)) continue;
    rows.push({
      pc: node.name,
      labelKey: node.name,
      label: board.labels?.[node.name] ?? null,
      displayName: node.displayName,
      isThisPc: node.isSelf,
      online: node.online,
      noApp: true,
      updatedAt: null,
      stale: false,
      appVersion: null,
      currentAccount: null,
      currentLabel: null,
      current: null,
      accountCount: 0,
    });
  }
  // いつ見ても同じ場所にあるように名前の順。アプリの無い PC と、止まっているらしい PC は後ろ
  const rank = (row: PcRow) => {
    if (row.isThisPc) return 0;
    if (appSeemsStopped(row)) return 3;
    return row.noApp ? 2 : 1;
  };
  return rows.sort(
    (a, b) =>
      rank(a) - rank(b) ||
      compareNames(a.label ?? a.pc, b.label ?? b.pc) ||
      (b.updatedAt ?? 0) - (a.updatedAt ?? 0),
  );
}
