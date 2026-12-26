import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PC_STATUS_QUERY_KEY,
  PcStatusPanel,
  type PcStatusPanelProps,
} from "@/blueish/PcStatusPanel";
import { toast } from "@/lib/toast";
import type { Provider } from "@/types";
import { server } from "../msw/server";

const now = Date.now();
const inTwoDays = new Date(now + 2 * 86_400_000).toISOString();

function renderPanel(props: PcStatusPanelProps = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PcStatusPanel {...props} />
    </QueryClientProvider>,
  );
}

function accountCard(accountId: string): Provider {
  return {
    id: `card-${accountId}`,
    name: accountId,
    settingsConfig: { env: {} },
    category: "official",
    meta: {
      authBinding: {
        source: "managed_account",
        authProvider: "claude_official",
        accountId,
      },
    },
  };
}

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("PcStatusPanel", () => {
  it("PC ごと・アカウントごとに、使用中・使える/上限・復活の曜日と時刻・リセット券を出す", async () => {
    server.use(
      http.post("http://tauri.local/pc_status_sync", () =>
        HttpResponse.json({
          thisPc: "mac-studio",
          repo: "owner/status",
          published: true,
          error: null,
          pcs: [
            {
              pc: "mac-studio",
              updatedAt: now,
              appVersion: "4.0.59",
              currentAccount: "a:1",
              accounts: [
                {
                  id: "a:1",
                  email: "a@example.com",
                  weeklyPct: 39,
                  weeklyResetsAt: inTwoDays,
                  requiresReauth: false,
                  queriedAt: now,
                },
                {
                  id: "b:1",
                  email: "b@example.com",
                  weeklyPct: 100,
                  weeklyResetsAt: inTwoDays,
                  requiresReauth: false,
                  queriedAt: now,
                  resetCredits: 2,
                  resetCreditsExpiresAt: inTwoDays,
                },
                {
                  id: "c:1",
                  email: "c@example.com",
                  weeklyPct: 100,
                  weeklyResetsAt: inTwoDays,
                  requiresReauth: false,
                  queriedAt: now,
                },
              ],
            },
            {
              pc: "macbook",
              updatedAt: now - 3 * 3_600_000,
              appVersion: "4.0.59",
              currentAccount: "b:1",
              accounts: [],
            },
          ],
        }),
      ),
    );
    renderPanel();
    expect(
      await screen.findByText(/使える 1 \/ 3 アカウント ・ 2 台/),
    ).toBeInTheDocument();
    const tables = screen.getAllByRole("table");
    const pcTable = within(tables[0]);
    expect(pcTable.getByText("この PC")).toBeInTheDocument();
    expect(pcTable.getByText("macbook")).toBeInTheDocument();
    expect(pcTable.getByText(/止まっているかも/)).toBeInTheDocument();
    const accountTable = within(tables[1]);
    expect(accountTable.getByText("使える")).toBeInTheDocument();
    expect(accountTable.getAllByText("上限")).toHaveLength(2);
    expect(
      accountTable.getAllByText(/^[日月火水木金土]曜 \d{2}:\d{2} に復活$/),
    ).toHaveLength(2);
    expect(accountTable.getByText("2 枚")).toBeInTheDocument();
    // ほかの PC（macbook）が使用中のアカウントの分も、PC の行に出る
    const macbook = pcTable.getByText("macbook").closest("tr")!;
    expect(within(macbook).getByText("2 枚")).toBeInTheDocument();
    // 読めていないアカウントは「—」でなく訳を出す（a は使用中・c はどの PC も使っていない）
    expect(
      accountTable.getByText("使用中の PC でまだ読めていません"),
    ).toBeInTheDocument();
    expect(
      accountTable.getByText("このアカウントを使っている PC で表示されます"),
    ).toBeInTheDocument();
    expect(
      accountTable.getByText(
        /^\d{1,2}\/\d{1,2}\([日月火水木金土]\) \d{2}:\d{2} まで$/,
      ),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/この PC の状況を書き出しました/),
    ).toBeInTheDocument();
  });

  it("gh が使えない時は理由を出す", async () => {
    server.use(
      http.post("http://tauri.local/pc_status_sync", () =>
        HttpResponse.json({
          thisPc: "mac-studio",
          repo: "owner/status",
          published: false,
          error: "gh が見つかりません",
          pcs: [],
        }),
      ),
    );
    renderPanel();
    expect(
      await screen.findByText(
        /ほかの PC との共有ができていません.*gh が見つかりません/,
      ),
    ).toBeInTheDocument();
  });

  it("上限のアカウントを使っている時は切り替えを勧め、一覧の「この PC で使う」でもカードと同じ切り替えをする", async () => {
    let syncs = 0;
    server.use(
      http.post("http://tauri.local/pc_status_sync", () => {
        syncs += 1;
        const usage = (id: string, weeklyPct: number) => ({
          id,
          email: `${id.slice(0, 1)}@example.com`,
          weeklyPct,
          weeklyResetsAt: inTwoDays,
          requiresReauth: false,
          queriedAt: now,
        });
        return HttpResponse.json({
          thisPc: "mac-studio",
          repo: "owner/status",
          published: false,
          error: null,
          pcs: [
            {
              pc: "mac-studio",
              updatedAt: now,
              appVersion: "4.0.59",
              currentAccount: "a:1",
              accounts: [
                usage("a:1", 100),
                usage("b:1", 20),
                usage("c:1", 5),
                usage("d:1", 30),
              ],
            },
            {
              pc: "macbook",
              updatedAt: now,
              appVersion: "4.0.59",
              currentAccount: "c:1",
              accounts: [],
            },
          ],
        });
      }),
    );
    const onSwitch = vi.fn().mockResolvedValue(undefined);
    const providers = Object.fromEntries(
      ["a:1", "b:1", "c:1"].map((id) => [`card-${id}`, accountCard(id)]),
    );
    renderPanel({ switcher: { providers, onSwitch } });
    const user = userEvent.setup();

    // 上の勧め: 空いている b を勧める（c は週 5% だが macbook が使用中なので後回し）
    expect(
      await screen.findByText(/この PC の a@example.com は上限です/),
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: /b@example.com に切り替える/ }),
    );
    expect(onSwitch).toHaveBeenCalledWith(providers["card-b:1"]);
    // 切り替えた後、この PC の今のアカウントを読み直す
    await waitFor(() => expect(syncs).toBe(2));

    const accountTable = within(screen.getAllByRole("table")[1]);
    const rowOf = (email: string) =>
      within(accountTable.getByText(email).closest("tr")!);
    expect(rowOf("a@example.com").getByText("使用中")).toBeInTheDocument();
    // この PC に未登録のアカウントは、ログインしてから使う
    expect(
      rowOf("d@example.com").getByRole("button", { name: "ログインして使う" }),
    ).toBeInTheDocument();
    expect(
      rowOf("a@example.com").queryByRole("button", { name: "この PC で使う" }),
    ).toBeNull();

    // ほかの PC が使っているアカウントは、共用になると出してからもう一度押して切り替える
    await user.click(
      rowOf("c@example.com").getByRole("button", { name: "この PC で使う" }),
    );
    expect(onSwitch).toHaveBeenCalledTimes(1);
    expect(
      rowOf("c@example.com").getByText("macbook と共用になります"),
    ).toBeInTheDocument();
    await user.click(
      rowOf("c@example.com").getByRole("button", { name: "共用で使う" }),
    );
    expect(onSwitch).toHaveBeenLastCalledWith(providers["card-c:1"]);
  });

  it("切り替えを渡さない時は「この PC で」の欄も勧めも出さない", async () => {
    server.use(
      http.post("http://tauri.local/pc_status_sync", () =>
        HttpResponse.json({
          thisPc: "mac-studio",
          repo: "owner/status",
          published: false,
          error: null,
          pcs: [
            {
              pc: "mac-studio",
              updatedAt: now,
              appVersion: "4.0.59",
              currentAccount: "a:1",
              accounts: [
                {
                  id: "a:1",
                  email: "a@example.com",
                  weeklyPct: 100,
                  weeklyResetsAt: inTwoDays,
                  requiresReauth: false,
                  queriedAt: now,
                },
              ],
            },
          ],
        }),
      ),
    );
    renderPanel();
    expect(
      await screen.findByText(/使える 0 \/ 1 アカウント/),
    ).toBeInTheDocument();
    expect(screen.queryByText("この PC で")).toBeNull();
    expect(screen.queryByText(/に切り替える/)).toBeNull();
  });

  it("未登録のアカウントは「ログインして使う」で、ログインが済むとできたカードへ切り替える。99% はほぼ上限として切り替えない", async () => {
    const usage = (id: string, weeklyPct: number) => ({
      id,
      email: `${id.slice(0, 1)}@example.com`,
      weeklyPct,
      weeklyResetsAt: inTwoDays,
      requiresReauth: false,
      queriedAt: now,
    });
    const startLogin = vi.fn();
    const copied = vi.fn();
    const copiedToast = vi.spyOn(toast, "success");
    server.use(
      http.post(
        "http://tauri.local/copy_text_to_clipboard",
        async ({ request }) => {
          copied(await request.json());
          return HttpResponse.json(null);
        },
      ),
      http.post("http://tauri.local/pc_status_sync", () =>
        HttpResponse.json({
          thisPc: "sub-note1",
          repo: "owner/status",
          published: false,
          error: null,
          pcs: [
            {
              pc: "sub-note1",
              updatedAt: now,
              appVersion: "4.0.59",
              currentAccount: "a:1",
              accounts: [usage("a:1", 50)],
            },
            {
              pc: "mac-studio",
              updatedAt: now,
              appVersion: "4.0.59",
              currentAccount: null,
              accounts: [usage("b:1", 20), usage("c:1", 99)],
            },
          ],
        }),
      ),
      http.post("http://tauri.local/auth_start_login", () => {
        startLogin();
        return HttpResponse.json({
          provider: "claude_official",
          device_code: "flow-1",
          user_code: "",
          verification_uri: "https://claude.ai/login",
          expires_in: 600,
          interval: 0,
          browser_opened: true,
        });
      }),
      http.post("http://tauri.local/auth_poll_for_account", () =>
        HttpResponse.json({
          id: "b:1",
          provider: "claude_official",
          login: "b@example.com",
          avatar_url: null,
          authenticated_at: 0,
          is_default: false,
          github_domain: "",
          requires_reauth: false,
        }),
      ),
    );
    const onSwitch = vi.fn().mockResolvedValue(undefined);
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = (providers: Record<string, Provider>) => (
      <QueryClientProvider client={client}>
        <PcStatusPanel switcher={{ providers, onSwitch }} />
      </QueryClientProvider>
    );
    const { rerender } = render(view({}));
    const user = userEvent.setup();

    expect(
      await screen.findByText(/使える 2 \/ 3 アカウント/),
    ).toBeInTheDocument();
    const accountTable = within(screen.getAllByRole("table")[1]);
    const rowOf = (email: string) =>
      within(accountTable.getByText(email).closest("tr")!);
    expect(rowOf("c@example.com").getByText("ほぼ上限")).toBeInTheDocument();
    expect(
      rowOf("c@example.com").getByRole("button", { name: "ログインだけする" }),
    ).toBeInTheDocument();

    await user.click(
      rowOf("b@example.com").getByRole("button", { name: "ログインして使う" }),
    );
    expect(startLogin).toHaveBeenCalledTimes(1);
    // 押した行のメールアドレスだけをコピーして知らせる（知らせの文にはアドレスを出さない）
    await waitFor(() =>
      expect(copiedToast).toHaveBeenCalledWith(
        "メールアドレスをコピーしました",
      ),
    );
    expect(copied.mock.calls).toEqual([[{ text: "b@example.com" }]]);
    // ログインが済むと、カードができるのを待つ
    expect(
      await screen.findByText(
        /ログインしました。b@example.com のカードができ次第/,
        undefined,
        { timeout: 5000 },
      ),
    ).toBeInTheDocument();
    expect(onSwitch).not.toHaveBeenCalled();

    // 後ろ側がアカウントのカードを作ると、そのカードへ切り替える
    const card = accountCard("b:1");
    rerender(view({ [card.id]: card }));
    await waitFor(() => expect(onSwitch).toHaveBeenCalledWith(card));
  });

  /** 並べ替えと、ログインのコピーの失敗を見る一覧 */
  function mockBoard() {
    const usage = (id: string, email: string | null, weeklyPct: number) => ({
      id: `${id}:1`,
      email,
      weeklyPct,
      weeklyResetsAt: inTwoDays,
      requiresReauth: false,
      queriedAt: now,
    });
    server.use(
      http.post("http://tauri.local/pc_status_sync", () =>
        HttpResponse.json({
          thisPc: "note1",
          repo: "owner/status",
          published: false,
          error: null,
          pcs: [
            {
              pc: "note1",
              updatedAt: now,
              appVersion: "4.0.59",
              currentAccount: "a:1",
              accounts: [
                usage("a", "a@example.com", 50),
                usage("b", "b@example.com", 20),
                usage("c", "c@example.com", 70),
                usage("nomail", null, 90),
              ],
            },
            {
              pc: "note10",
              updatedAt: now - 60_000,
              appVersion: "4.0.59",
              currentAccount: "c:1",
              accounts: [],
            },
            {
              pc: "note2",
              updatedAt: now - 600_000,
              appVersion: "4.0.59",
              currentAccount: null,
              accounts: [],
            },
          ],
        }),
      ),
    );
  }
  const firstCells = (table: number) =>
    within(screen.getAllByRole("table")[table])
      .getAllByRole("row")
      .slice(1)
      .map((row) => within(row).getAllByRole("cell")[0].textContent);

  it("見出しで 昇順 → 降順 → 基本の順 に替わり、値の無い行は末尾。並びは開き直しても残る", async () => {
    mockBoard();
    const user = userEvent.setup();
    const { unmount } = renderPanel();
    await screen.findByText(/3 台/);
    const base = ["note1この PC", "note2", "note10"];
    expect(firstCells(0)).toEqual(base);

    const header = () =>
      within(screen.getAllByRole("table")[0]).getByRole("columnheader", {
        name: "使用中のアカウント",
      });
    const button = () => within(header()).getByRole("button");
    expect(header()).toHaveAttribute("aria-sort", "none");

    // キーボードだけでも並べ替えられる
    button().focus();
    await user.keyboard("{Enter}");
    expect(header()).toHaveAttribute("aria-sort", "ascending");
    expect(firstCells(0)).toEqual(["note1この PC", "note10", "note2"]);
    await user.keyboard(" ");
    expect(header()).toHaveAttribute("aria-sort", "descending");
    expect(firstCells(0)).toEqual(["note10", "note1この PC", "note2"]);
    expect(
      screen.getByText(/PC ごと（「使用中のアカウント」の降順）/),
    ).toBeInTheDocument();

    // 開き直しても同じ並び。もう 1 つの表には影響しない
    unmount();
    renderPanel();
    await screen.findByText(/3 台/);
    expect(header()).toHaveAttribute("aria-sort", "descending");
    expect(firstCells(0)[0]).toBe("note10");
    expect(firstCells(1)[0]).toBe("a@example.com");

    await user.click(button());
    expect(header()).toHaveAttribute("aria-sort", "none");
    expect(firstCells(0)).toEqual(base);
    expect(localStorage.length).toBe(0);
  });

  it("残した並びが壊れていれば基本の順で出し、「基本の順に戻す」でも戻せる", async () => {
    localStorage.setItem("blueish.pc-status.sort.pc", "{broken");
    localStorage.setItem(
      "blueish.pc-status.sort.account",
      JSON.stringify({ key: "weekly", dir: "desc" }),
    );
    mockBoard();
    renderPanel();
    await screen.findByText(/3 台/);
    expect(firstCells(0)[0]).toBe("note1この PC");
    expect(firstCells(1)).toEqual([
      "Claude (nomail)",
      "c@example.com",
      "a@example.com",
      "b@example.com",
    ]);
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "基本の順に戻す" }));
    expect(firstCells(1)[0]).toBe("a@example.com");
  });

  it("コピーに失敗してもログインは始める。メールの分からないアカウントではコピーしない", async () => {
    mockBoard();
    const startLogin = vi.fn();
    const copy = vi.fn();
    const failed = vi.spyOn(toast, "warning");
    vi.spyOn(console, "error").mockImplementation(() => {});
    server.use(
      http.post("http://tauri.local/copy_text_to_clipboard", () => {
        copy();
        return new HttpResponse("clipboard busy", { status: 500 });
      }),
      http.post("http://tauri.local/auth_start_login", () => {
        startLogin();
        return new HttpResponse("stop here", { status: 500 });
      }),
    );
    const user = userEvent.setup();
    // userEvent が用意するクリップボードも失敗させる（2 つ目の写し方）
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new Error("denied"),
    );
    renderPanel({ switcher: { providers: {}, onSwitch: vi.fn() } });
    await screen.findByText(/3 台/);
    const loginOf = (name: string) =>
      within(
        within(screen.getAllByRole("table")[1]).getByText(name).closest("tr")!,
      ).getByRole("button", { name: "ログインして使う" });

    await user.click(loginOf("b@example.com"));
    await waitFor(() =>
      expect(failed).toHaveBeenCalledWith(
        "メールアドレスをコピーできませんでした",
      ),
    );
    await waitFor(() => expect(startLogin).toHaveBeenCalledTimes(1));
    expect(copy).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/コピー済み/)).toBeNull();

    await user.click(await screen.findByRole("button", { name: "やめる" }));
    await user.click(loginOf("Claude (nomail)"));
    await waitFor(() => expect(startLogin).toHaveBeenCalledTimes(2));
    expect(copy).toHaveBeenCalledTimes(1);
  });

  it("ログインの案内には、メールアドレスをコピーできた時だけその旨を出す", async () => {
    mockBoard();
    let copyWorks = true;
    server.use(
      http.post("http://tauri.local/copy_text_to_clipboard", () =>
        copyWorks
          ? HttpResponse.json(null)
          : new HttpResponse("busy", { status: 500 }),
      ),
      http.post("http://tauri.local/auth_start_login", () =>
        HttpResponse.json({
          provider: "claude_official",
          device_code: "flow-1",
          user_code: "",
          verification_uri: "https://claude.ai/login",
          expires_in: 600,
          interval: 5,
          browser_opened: true,
        }),
      ),
      http.post("http://tauri.local/auth_poll_for_account", () =>
        HttpResponse.json(null),
      ),
      http.post("http://tauri.local/auth_cancel_login", () =>
        HttpResponse.json(true),
      ),
    );
    const failed = vi.spyOn(toast, "warning");
    const user = userEvent.setup();
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(
      new Error("denied"),
    );
    renderPanel({ switcher: { providers: {}, onSwitch: vi.fn() } });
    await screen.findByText(/3 台/);
    const login = () =>
      user.click(
        within(
          within(screen.getAllByRole("table")[1])
            .getByText("b@example.com")
            .closest("tr")!,
        ).getByRole("button", { name: "ログインして使う" }),
      );
    await login();
    expect(
      await screen.findByText(/メールアドレスはコピー済みです/),
    ).toBeInTheDocument();

    // 同じアカウントでやり直してコピーに失敗したら、前の「コピー済み」は残さない
    await user.click(screen.getByRole("button", { name: "やめる" }));
    copyWorks = false;
    await login();
    await waitFor(() => expect(failed).toHaveBeenCalled());
    expect(
      await screen.findByText(/のアカウントでログインしてください/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/コピー済み/)).toBeNull();
  });

  describe("一覧から外す", () => {
    const stoppedAt = now - 5 * 3_600_000;
    function mockStopped(remove: () => Response) {
      const removed = vi.fn();
      let syncs = 0;
      const pc = (name: string, updatedAt: number) => ({
        pc: name,
        updatedAt,
        appVersion: "4.0.59",
        currentAccount: null,
        accounts: [],
      });
      server.use(
        http.post("http://tauri.local/pc_status_sync", () => {
          syncs += 1;
          return HttpResponse.json({
            thisPc: "me",
            repo: "owner/status",
            published: false,
            error: null,
            pcs: [pc("me", stoppedAt), pc("alive", now), pc("old", stoppedAt)],
          });
        }),
        http.post(
          "http://tauri.local/pc_status_remove",
          async ({ request }) => {
            removed(await request.json());
            return remove();
          },
        ),
      );
      return { removed, syncs: () => syncs };
    }

    it("止まっているほかの PC だけに出し、確かめてから、見ていた最終更新を添えて外す", async () => {
      const { removed } = mockStopped(() => HttpResponse.json(null));
      const user = userEvent.setup();
      renderPanel();
      await screen.findByText(/3 台/);
      const button = screen.getByRole("button", { name: /old.*一覧から外す/ });
      expect(
        screen.getAllByRole("button", { name: /一覧から外す/ }),
      ).toHaveLength(1);

      await user.click(button);
      await user.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "やめる",
        }),
      );
      expect(removed).not.toHaveBeenCalled();
      expect(screen.getByText("old")).toBeInTheDocument();

      await user.click(button);
      await user.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "外す",
        }),
      );
      await screen.findByText(/2 台/);
      expect(removed.mock.calls).toEqual([
        [{ pc: "old", updatedAt: stoppedAt }],
      ]);
      expect(screen.queryByText("old")).toBeNull();
    });

    it("外す前に始まった同期が後から返っても、外した行を戻さない", async () => {
      mockStopped(() => HttpResponse.json(null));
      const user = userEvent.setup();
      const client = new QueryClient();
      render(
        <QueryClientProvider client={client}>
          <PcStatusPanel />
        </QueryClientProvider>,
      );
      await screen.findByText(/3 台/);
      const before = client.getQueryData(PC_STATUS_QUERY_KEY);
      let finishSync = () => {};
      let answered = false;
      server.use(
        http.post("http://tauri.local/pc_status_sync", async () => {
          await new Promise<void>((resolve) => (finishSync = resolve));
          answered = true;
          return HttpResponse.json(before as object);
        }),
      );
      await user.click(screen.getByTitle("同期"));
      await user.click(
        screen.getByRole("button", { name: /old.*一覧から外す/ }),
      );
      await user.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "外す",
        }),
      );
      await screen.findByText(/2 台/);
      finishSync();
      await waitFor(() => expect(answered).toBe(true));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(screen.getByText(/2 台/)).toBeInTheDocument();
    });

    it("断られた時は行を残し、訳を知らせて読み直す", async () => {
      const { syncs } = mockStopped(
        () => new HttpResponse("新しくなっていました", { status: 500 }),
      );
      const failed = vi.spyOn(toast, "error");
      const user = userEvent.setup();
      renderPanel();
      await screen.findByText(/3 台/);
      await user.click(
        screen.getByRole("button", { name: /old.*一覧から外す/ }),
      );
      await user.click(
        within(await screen.findByRole("dialog")).getByRole("button", {
          name: "外す",
        }),
      );
      await waitFor(() =>
        expect(failed).toHaveBeenCalledWith(
          expect.stringContaining("新しくなっていました"),
        ),
      );
      await waitFor(() => expect(syncs()).toBe(2));
      expect(screen.getByText("old")).toBeInTheDocument();
    });
  });
});
