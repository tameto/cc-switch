/**
 * BLUEISH 版: 「PC とアカウント」の一覧から、この PC の Claude Code のアカウントを切り替える。
 * 切り替えはカードの「使用」と同じ（そのアカウントを結び付けた公式のカードへ切り替える）ので、
 * ここではどのカードへ切り替えるかと、どのアカウントを勧めるかだけを決める。
 */
import { resolveManagedAccountId } from "@/lib/authBinding";
import type { Provider } from "@/types";
import type { AccountRow } from "./pcStatus";

/** 使用率がこれ以上なら、ほかのアカウントへの切り替えを勧める */
export const SUGGEST_SWITCH_AT_PCT = 90;

function isOfficialClaude(provider: Provider): boolean {
  if (provider.category === "official") return true;
  const baseUrl = provider.settingsConfig?.env?.ANTHROPIC_BASE_URL;
  return !baseUrl || (typeof baseUrl === "string" && baseUrl.trim() === "");
}

/** アカウント → この PC でそのアカウントを結び付けた公式のカード（同じアカウントが複数なら並びの先頭） */
export function accountProviders(
  providers: Record<string, Provider>,
): Map<string, Provider> {
  const sorted = Object.values(providers).sort(
    (a, b) =>
      (a.sortIndex ?? Number.MAX_SAFE_INTEGER) -
        (b.sortIndex ?? Number.MAX_SAFE_INTEGER) ||
      (a.createdAt ?? 0) - (b.createdAt ?? 0),
  );
  const map = new Map<string, Provider>();
  for (const provider of sorted) {
    const id = resolveManagedAccountId(
      provider.meta,
      "claude_official",
    )?.trim();
    if (!id || map.has(id) || !isOfficialClaude(provider)) continue;
    map.set(id, provider);
  }
  return map;
}

/** この PC のアカウントを替えたほうがいいか（上限・使用率が高い・アカウントが分からない） */
export function shouldSuggestSwitch(current: AccountRow | null): boolean {
  if (!current) return true;
  if (current.state === "limited") return true;
  return (
    (current.weeklyPct ?? 0) >= SUGGEST_SWITCH_AT_PCT ||
    (current.sessionPct ?? 0) >= SUGGEST_SWITCH_AT_PCT
  );
}

export interface SwitchTarget {
  row: AccountRow;
  /** ほかの PC も使っている（同じ上限を分け合う） */
  shared: boolean;
}

/**
 * 切り替え先のおすすめ。使えるアカウントのうち、この PC で切り替えられて（カードがあり、
 * この PC で再ログインが要らない）、今のアカウントでないもの。ほかの PC が使っていないものを先に、
 * その中では一覧の並び（使える同士は週の使用率の低い順）の先頭。
 */
export function pickSwitchTarget(
  rows: AccountRow[],
  thisPc: string,
  currentAccount: string | null,
  canSwitch: (accountId: string) => boolean,
): SwitchTarget | null {
  const candidates = rows.filter(
    (row) =>
      row.state === "available" &&
      row.id !== currentAccount &&
      canSwitch(row.id) &&
      !row.reauthOn.includes(thisPc),
  );
  const free = candidates.find((row) => row.usedBy.length === 0);
  if (free) return { row: free, shared: false };
  const first = candidates[0];
  return first ? { row: first, shared: true } : null;
}
