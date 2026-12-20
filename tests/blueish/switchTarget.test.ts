import { describe, expect, it } from "vitest";
import type { AccountRow } from "@/blueish/pcStatus";
import {
  accountProviders,
  pickSwitchTarget,
  shouldSuggestSwitch,
} from "@/blueish/switchTarget";
import type { Provider } from "@/types";

function card(
  id: string,
  accountId: string | null,
  extra: Partial<Provider> = {},
): Provider {
  return {
    id,
    name: id,
    settingsConfig: { env: {} },
    category: "official",
    meta: accountId
      ? {
          authBinding: {
            source: "managed_account",
            authProvider: "claude_official",
            accountId,
          },
        }
      : undefined,
    ...extra,
  };
}

function row(id: string, extra: Partial<AccountRow> = {}): AccountRow {
  return {
    id,
    label: `${id}@example.com`,
    usedBy: [],
    registeredOn: ["mac-studio"],
    reauthOn: [],
    weeklyPct: 10,
    weeklyResetsAt: null,
    weeklyResetPassed: false,
    sessionPct: 0,
    sessionResetsAt: null,
    resetCredits: null,
    queriedAt: null,
    source: "mac-studio",
    state: "available",
    availableAt: null,
    nearlyLimited: false,
    ...extra,
  };
}

describe("一覧からの切り替え", () => {
  it("アカウントを結び付けた公式のカードだけを、アカウントから引けるようにする", () => {
    const map = accountProviders({
      a: card("a", "acc-a"),
      // 接続先を指定したカードは公式でないので切り替え先にしない
      proxy: card("proxy", "acc-p", {
        category: "custom",
        settingsConfig: { env: { ANTHROPIC_BASE_URL: "https://example.com" } },
      }),
      // アカウントを結び付けていないカード（既定のログイン）
      plain: card("plain", null),
      // 同じアカウントのカードが 2 つなら並びの先頭
      b2: card("b2", "acc-b", { sortIndex: 2 }),
      b1: card("b1", "acc-b", { sortIndex: 1 }),
    });
    expect([...map.keys()].sort()).toEqual(["acc-a", "acc-b"]);
    expect(map.get("acc-b")?.id).toBe("b1");
  });

  it("上限・使用率 90% 以上・アカウント不明の時だけ切り替えを勧める", () => {
    expect(shouldSuggestSwitch(null)).toBe(true);
    expect(shouldSuggestSwitch(row("a", { state: "limited" }))).toBe(true);
    expect(shouldSuggestSwitch(row("a", { weeklyPct: 95 }))).toBe(true);
    expect(shouldSuggestSwitch(row("a", { sessionPct: 92 }))).toBe(true);
    expect(shouldSuggestSwitch(row("a", { weeklyPct: 65 }))).toBe(false);
    // 使用率が分からない時はうるさくしない
    expect(
      shouldSuggestSwitch(row("a", { state: "unknown", weeklyPct: null })),
    ).toBe(false);
  });

  it("勧めるのは、この PC で切り替えられて、ほかの PC が使っていない使えるアカウント", () => {
    const rows = [
      row("used", { weeklyPct: 5, usedBy: ["main-note"] }),
      row("unregistered", { weeklyPct: 8 }),
      row("reauth", { weeklyPct: 9, reauthOn: ["mac-studio"] }),
      row("current", { weeklyPct: 10 }),
      row("free", { weeklyPct: 40 }),
      row("limited", { state: "limited", weeklyPct: 100 }),
    ];
    const canSwitch = (id: string) => id !== "unregistered";
    expect(pickSwitchTarget(rows, "mac-studio", "current", canSwitch)).toEqual({
      row: rows[4],
      shared: false,
    });
  });

  it("空いているアカウントが無ければ、ほかの PC と共用になるものを共用と分かる形で勧める", () => {
    const rows = [
      row("used", { weeklyPct: 5, usedBy: ["main-note"] }),
      row("current", { weeklyPct: 100, state: "limited" }),
    ];
    expect(pickSwitchTarget(rows, "mac-studio", "current", () => true)).toEqual(
      { row: rows[0], shared: true },
    );
    expect(
      pickSwitchTarget(
        [row("current", { state: "limited" })],
        "mac-studio",
        "current",
        () => true,
      ),
    ).toBeNull();
  });
});
