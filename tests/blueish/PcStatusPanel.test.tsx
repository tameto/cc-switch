import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, within } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { PcStatusPanel } from "@/blueish/PcStatusPanel";
import { server } from "../msw/server";

const now = Date.now();
const inTwoDays = new Date(now + 2 * 86_400_000).toISOString();

function renderPanel() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PcStatusPanel />
    </QueryClientProvider>,
  );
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
      await screen.findByText(/使える 1 \/ 2 アカウント ・ 2 台/),
    ).toBeInTheDocument();
    const tables = screen.getAllByRole("table");
    const pcTable = within(tables[0]);
    expect(pcTable.getByText("この PC")).toBeInTheDocument();
    expect(pcTable.getByText("macbook")).toBeInTheDocument();
    expect(pcTable.getByText(/止まっているかも/)).toBeInTheDocument();
    const accountTable = within(tables[1]);
    expect(accountTable.getByText("使える")).toBeInTheDocument();
    expect(accountTable.getByText("上限")).toBeInTheDocument();
    expect(
      accountTable.getByText(/^[日月火水木金土]曜 \d{2}:\d{2} に復活$/),
    ).toBeInTheDocument();
    expect(accountTable.getByText("2 枚")).toBeInTheDocument();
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
});
