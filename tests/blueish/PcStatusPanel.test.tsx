import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import {
  PcStatusPanel,
  type PcStatusPanelProps,
} from "@/blueish/PcStatusPanel";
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
    server.use(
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
});
