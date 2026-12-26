import { describe, expect, it } from "vitest";
import {
  buildAccountRows,
  buildPcRows,
  labelFor,
  pcsUsingAccount,
  type PcStatusBoard,
} from "@/blueish/pcStatus";
import { formatAgo, formatRemaining, formatWeekdayTime } from "@/blueish/time";

const NOW = Date.parse("2026-12-20T12:00:00+09:00");

function board(): PcStatusBoard {
  return {
    thisPc: "mac-studio",
    repo: "owner/status",
    published: false,
    pcs: [
      {
        pc: "mac-studio",
        updatedAt: NOW - 60_000,
        appVersion: "4.0.59",
        currentAccount: "a:1",
        accounts: [
          {
            id: "a:1",
            email: "a@example.com",
            weeklyPct: 39,
            weeklyResetsAt: "2026-12-26T13:00:00+00:00",
            sessionPct: 0,
            requiresReauth: false,
            queriedAt: NOW - 60_000,
          },
          {
            id: "b:1",
            email: "b@example.com",
            weeklyPct: 100,
            weeklyResetsAt: "2026-12-24T01:00:00+00:00",
            requiresReauth: false,
            queriedAt: NOW - 3_600_000,
            resetCredits: 2,
          },
          {
            id: "c:1",
            email: "c@example.com",
            weeklyPct: 100,
            // 過ぎている → 復活済み
            weeklyResetsAt: "2026-12-19T01:00:00+00:00",
            requiresReauth: false,
            queriedAt: NOW - 86_400_000,
          },
        ],
      },
      {
        pc: "macbook",
        updatedAt: NOW - 3 * 3_600_000,
        appVersion: "4.0.59",
        currentAccount: "b:1",
        accounts: [
          {
            id: "b:1",
            email: "b@example.com",
            weeklyPct: 100,
            weeklyResetsAt: "2026-12-24T01:00:00+00:00",
            requiresReauth: true,
            queriedAt: NOW - 7_200_000, // mac-studio の方が新しい
          },
          { id: "d:1", email: null, requiresReauth: false },
        ],
      },
    ],
  };
}

describe("buildAccountRows", () => {
  it("この PC で使用中 → 使える → 上限 → 不明の順に並べ、PC をまとめる", () => {
    const rows = buildAccountRows(board(), NOW);
    expect(rows.map((r) => [r.id, r.state])).toEqual([
      ["a:1", "available"],
      ["c:1", "available"],
      ["b:1", "limited"],
      ["d:1", "unknown"],
    ]);
    const b = rows.find((r) => r.id === "b:1")!;
    expect(b.usedBy).toEqual(["macbook"]);
    expect(b.registeredOn).toEqual(["mac-studio", "macbook"]);
    expect(b.reauthOn).toEqual(["macbook"]);
    expect(b.source).toBe("mac-studio");
    expect(b.resetCredits).toBe(2);
    expect(b.availableAt).toBe("2026-12-24T01:00:00+00:00");
    const c = rows.find((r) => r.id === "c:1")!;
    expect(c.weeklyPct).toBe(0);
    expect(c.weeklyResetPassed).toBe(true);
    expect(rows.find((r) => r.id === "d:1")!.label).toBe("Claude (d:1)");
    expect(rows.find((r) => r.id === "a:1")!.resetCredits).toBeNull();
  });
});

describe("基本の並び順", () => {
  const usage = (id: string, weeklyPct: number | null, resets?: string) => ({
    id: `${id}:1`,
    email: `${id}@example.com`,
    weeklyPct,
    weeklyResetsAt: resets ?? "2026-12-26T13:00:00+00:00",
    requiresReauth: false,
    queriedAt: NOW,
  });
  const pc = (name: string, currentAccount: string | null = null) => ({
    pc: name,
    updatedAt: NOW - 60_000,
    appVersion: "4.0.59",
    currentAccount,
    accounts: [] as ReturnType<typeof usage>[],
  });

  it("アカウント: 使用中 → 空き（使用率の低い順）→ ほかの PC が使用中 → 上限（早い順・時刻不明は後）→ 不明", () => {
    const me = pc("desk", "current:1");
    me.accounts = [
      usage("unknown", null),
      { ...usage("full-notime", 100), weeklyResetsAt: null as never },
      usage("full-late", 100, "2026-12-25T00:00:00Z"),
      usage("full-soon", 97, "2026-12-21T00:00:00Z"),
      usage("shared-high", 40),
      usage("shared-low", 1),
      usage("free-high", 80),
      usage("free-low", 10),
      usage("current", 100, "2026-12-26T00:00:00Z"),
    ];
    const rows = buildAccountRows(
      {
        thisPc: "desk",
        repo: "owner/status",
        published: false,
        pcs: [me, pc("n1", "shared-high:1"), pc("n2", "shared-low:1")],
      },
      NOW,
    );
    expect(rows.map((r) => r.id.split(":")[0])).toEqual([
      "current",
      "free-low",
      "free-high",
      "shared-low",
      "shared-high",
      "full-soon",
      "full-late",
      "full-notime",
      "unknown",
    ]);
  });

  it("PC: この PC → 表示名の順（数字は数として）→ アプリ未導入 → 止まっているかも。オフラインの PC は動かさない", () => {
    const old = NOW - 5 * 3_600_000;
    const rows = buildPcRows(
      {
        thisPc: "note2",
        repo: "owner/status",
        published: false,
        pcs: [
          { ...pc("aaa-stopped"), updatedAt: old },
          pc("note10"),
          pc("zzz"),
          { ...pc("note3"), updatedAt: old },
          pc("note2"),
          pc("note1"),
        ],
        tailnet: [
          { name: "bare", displayName: "Bare", online: true, isSelf: false },
          {
            name: "note3",
            displayName: "Note 3",
            online: false,
            isSelf: false,
          },
        ],
        labels: { zzz: "bench" },
      },
      NOW,
    );
    expect(rows.map((r) => r.label ?? r.pc)).toEqual([
      "note2",
      "bench",
      "note1",
      "note3",
      "note10",
      "bare",
      "aaa-stopped",
    ]);
  });
});

describe("buildPcRows", () => {
  it("この PC を先頭にし、止まっている PC に印を付ける", () => {
    const rows = buildPcRows(board(), NOW);
    expect(rows.map((r) => r.pc)).toEqual(["mac-studio", "macbook"]);
    expect(rows[0].isThisPc).toBe(true);
    expect(rows[0].currentLabel).toBe("a@example.com");
    expect(rows[0].stale).toBe(false);
    expect(rows[1].stale).toBe(true);
  });
});

describe("Tailscale とラベル", () => {
  it("Tailscale の一覧と突き合わせ、アプリの無い PC も行にする", () => {
    const b: PcStatusBoard = {
      ...board(),
      tailnet: [
        {
          name: "mac-studio",
          displayName: "Mac Studio",
          online: true,
          isSelf: true,
        },
        {
          name: "macbook-sub-note1",
          displayName: "MacBook Pro (3)",
          online: false,
          isSelf: false,
        },
      ],
      labels: { "mac-studio": "本社のメイン", "macbook-sub-note1": "サブ1" },
    };
    b.pcs[0].tailnetName = "mac-studio";
    const rows = buildPcRows(b, NOW);
    const studio = rows.find((row) => row.pc === "mac-studio")!;
    expect(studio.label).toBe("本社のメイン");
    expect(studio.online).toBe(true);
    expect(studio.noApp).toBe(false);
    const sub = rows.find((row) => row.pc === "macbook-sub-note1")!;
    expect(sub).toMatchObject({
      noApp: true,
      online: false,
      label: "サブ1",
      labelKey: "macbook-sub-note1",
    });
    // アプリの無い PC は、動いている PC の後・止まっているかもしれない PC（macbook）の前
    expect(rows.indexOf(sub)).toBe(rows.length - 2);
    expect(rows[rows.length - 1].pc).toBe("macbook");
  });

  it("カードに出す PC はラベルで、この PC を先に", () => {
    const b: PcStatusBoard = {
      ...board(),
      labels: { "mac-studio": "本社のメイン" },
    };
    expect(labelFor(b, "mac-studio")).toBe("本社のメイン");
    expect(labelFor(b, "unknown")).toBeNull();
    expect(pcsUsingAccount(b, "a:1").map((pc) => pc.display)).toEqual([
      "本社のメイン",
    ]);
    expect(pcsUsingAccount(b, "zzz")).toEqual([]);
    expect(pcsUsingAccount(undefined, "a:1")).toEqual([]);
  });

  it("アカウントを登録していない PC も、ほかの PC の登録から使用中のアカウントを引く", () => {
    const b: PcStatusBoard = {
      ...board(),
      pcs: [
        ...board().pcs,
        {
          pc: "note",
          updatedAt: NOW - 60_000,
          appVersion: "4.0.59",
          currentAccount: "b:1",
          accounts: [],
        },
      ],
    };
    const note = buildPcRows(b, NOW).find((row) => row.pc === "note")!;
    expect(note.current?.email).toBe("b@example.com");
    expect(note.currentLabel).toBe("b@example.com");
  });

  it("Tailscale の名前に付けたラベルは、アプリの PC 名が違っても引ける", () => {
    const b: PcStatusBoard = {
      ...board(),
      labels: { "mac-studio-ts": "本社" },
    };
    b.pcs[0].tailnetName = "mac-studio-ts";
    expect(labelFor(b, "mac-studio")).toBe("本社");
  });
});

describe("time", () => {
  it("曜日と時刻・残り・経過を日本語で書く", () => {
    // 2026-12-26 13:00 UTC は土曜 22:00 JST。試験は TZ に依らないよう曜日の形だけ見る
    expect(formatWeekdayTime("2026-12-26T13:00:00+00:00")).toMatch(
      /^\d{1,2}\/\d{1,2}\([日月火水木金土]\) \d{2}:\d{2}$/,
    );
    expect(formatWeekdayTime("bad")).toBeNull();
    expect(
      formatRemaining(
        new Date(NOW + (2 * 1440 + 3 * 60 + 5) * 60_000).toISOString(),
        NOW,
      ),
    ).toBe("あと 2日3時間");
    expect(
      formatRemaining(new Date(NOW + 65 * 60_000).toISOString(), NOW),
    ).toBe("あと 1時間5分");
    expect(formatRemaining(new Date(NOW - 1).toISOString(), NOW)).toBeNull();
    expect(formatAgo(NOW - 5 * 60_000, NOW)).toBe("5分前");
    expect(formatAgo(NOW - 3 * 86_400_000, NOW)).toBe("3日前");
  });

  it("週・5時間枠が 95% 以上のアカウントはほぼ上限として、使える数に入れない", () => {
    const b = board();
    b.pcs[0].accounts[0].weeklyPct = 99;
    const rows = buildAccountRows(b, NOW);
    const nearly = rows.find((row) => row.id === "a:1")!;
    expect(nearly.state).toBe("limited");
    expect(nearly.nearlyLimited).toBe(true);
    expect(nearly.availableAt).toBe(b.pcs[0].accounts[0].weeklyResetsAt);
    const full = rows.find((row) => row.id === "b:1")!;
    expect(full.nearlyLimited).toBe(false);
  });

  it("リセット券は、使用率の新しい PC が読めていなくても、券を読めた PC の新しい値を使う", () => {
    const b = board();
    const mine = b.pcs[0].accounts[1];
    mine.resetCreditsExpiresAt = "2026-12-25T07:59:00+00:00";
    mine.resetCreditsAt = NOW - 3_600_000;
    // 前の版の PC: 使用率は新しいが、券は null
    b.pcs[1].accounts[0].queriedAt = NOW;
    const row = buildAccountRows(b, NOW).find((r) => r.id === "b:1")!;
    expect(row.source).toBe("macbook");
    expect(row.resetCredits).toBe(2);
    expect(row.resetCreditsExpiresAt).toBe("2026-12-25T07:59:00+00:00");
    const pc = buildPcRows(b, NOW).find((r) => r.pc === "macbook")!;
    expect(pc.resetCredits).toBe(2);
    // 期限が過ぎた値は出さない
    const later = Date.parse("2026-12-26T00:00:00Z");
    expect(
      buildAccountRows(b, later).find((r) => r.id === "b:1")!.resetCredits,
    ).toBeNull();
  });

  it("リセット券の 0 枚と、取れていないを分ける", () => {
    const b = board();
    b.pcs[0].accounts[0].resetCredits = 0;
    const rows = buildAccountRows(b, NOW);
    expect(rows.find((r) => r.id === "a:1")!.resetCredits).toBe(0);
    expect(rows.find((r) => r.id === "c:1")!.resetCredits).toBeNull();
  });
});
