/**
 * BLUEISH 版: 全 PC の Claude Code の状況。
 * - どの PC がどのアカウントを使っているか
 * - 今使えるアカウントと、上限のアカウントが何曜日の何時に復活するか
 * - リセット券の残り（取れたアカウントだけ）
 */
import { useEffect, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Check,
  ChevronDown,
  ChevronUp,
  Pencil,
  RefreshCw,
  X,
} from "lucide-react";
import { ConfirmDialog } from "@/components/ConfirmDialog";
import { Button } from "@/components/ui/button";
import { subscriptionApi } from "@/lib/api/subscription";
import { copyText } from "@/lib/clipboard";
import { toast } from "@/lib/toast";
import type { Provider } from "@/types";
import {
  accountProviders,
  pickSwitchTarget,
  shouldSuggestSwitch,
} from "./switchTarget";
import {
  SwitchCell,
  SwitchSuggestion,
  type LoginFor,
  type SwitchTo,
} from "./AccountSwitch";
import { LoginToUseBar, useLoginToUse, type LoginTarget } from "./LoginToUse";
import { SortCaption, SortHeaderRow } from "./SortHeader";
import {
  ACCOUNT_COLUMNS,
  accountSortValue,
  PC_COLUMNS,
  pcSortValue,
  sortRows,
  useTableSort,
} from "./tableSort";
import {
  appSeemsStopped,
  buildAccountRows,
  buildPcRows,
  PC_STATUS_QUERY_KEY,
  pcDisplay,
  pcStatusApi,
  type AccountRow,
  type PcRow,
  type PcStatusBoard,
} from "./pcStatus";
import {
  formatAgo,
  formatMonthDay,
  formatRemaining,
  formatWeekdayFirst,
  formatWeekdayTime,
  isPast,
} from "./time";

export { PC_STATUS_QUERY_KEY };

function pct(value: number | null | undefined): string {
  return value == null ? "—" : `${Math.round(value)}%`;
}

function Bar({ value }: { value: number | null }) {
  if (value == null) return null;
  const width = Math.max(0, Math.min(100, value));
  const tone =
    width >= 100 ? "bg-danger" : width >= 80 ? "bg-warning" : "bg-success";
  return (
    <div className="mt-1 h-1 w-16 overflow-hidden rounded-full bg-subtle">
      <div className={`h-full ${tone}`} style={{ width: `${width}%` }} />
    </div>
  );
}

function Chip({
  tone,
  children,
}: {
  tone: "ok" | "ng" | "warn" | "muted" | "info";
  children: React.ReactNode;
}) {
  const cls = {
    ok: "bg-success-soft text-success-text",
    ng: "bg-danger-soft text-danger-text",
    warn: "bg-warning-soft text-warning-text",
    muted: "bg-subtle text-fg-3",
    info: "bg-subtle text-fg-1",
  }[tone];
  return (
    <span
      className={`inline-flex items-center whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ${cls}`}
    >
      {children}
    </span>
  );
}

function ResetCell({
  resetsAt,
  passed,
  now,
}: {
  resetsAt: string | null;
  passed?: boolean;
  now: number;
}) {
  if (passed) return <span className="text-success-text">復活済み</span>;
  const at = formatWeekdayFirst(resetsAt);
  if (!at) return <span className="text-fg-3">—</span>;
  // 曜日と時刻を先頭に大きく、日付と残りは下に小さく
  return (
    <div className="leading-tight">
      <div className="whitespace-nowrap text-sm font-semibold text-fg-1">
        {at}
      </div>
      <div className="whitespace-nowrap text-xs text-fg-3">
        {formatMonthDay(resetsAt)} ・ {formatRemaining(resetsAt, now)}
      </div>
    </div>
  );
}

/**
 * リセット券の残りと一番早い期限。枚数は、アカウントを使用中の PC の Claude Code の控えからだけ
 * 読める。読めない時は訳を書く（0 枚とは別）
 */
function ResetCreditsCell({
  left,
  expiresAt,
  inUse,
}: {
  left: number | null | undefined;
  expiresAt: string | null | undefined;
  /** どれかの PC で使用中か */
  inUse: boolean;
}) {
  if (left == null)
    return (
      <div className="max-w-[150px] whitespace-normal text-xs leading-tight text-fg-3">
        {inUse
          ? "使用中の PC でまだ読めていません"
          : "このアカウントを使っている PC で表示されます"}
      </div>
    );
  const until = left > 0 ? formatWeekdayTime(expiresAt) : null;
  return (
    <div className="whitespace-nowrap leading-tight">
      <div>{left} 枚</div>
      {until && <div className="text-xs text-fg-3">{until} まで</div>}
    </div>
  );
}

function StateCell({ row, now }: { row: AccountRow; now: number }) {
  if (row.state === "available") return <Chip tone="ok">使える</Chip>;
  if (row.state === "limited") {
    const at = formatWeekdayFirst(row.availableAt);
    return (
      <div className="leading-tight">
        <Chip tone="ng">{row.nearlyLimited ? "ほぼ上限" : "上限"}</Chip>
        {at && !isPast(row.availableAt, now) && (
          <div className="mt-0.5 whitespace-nowrap text-xs text-fg-2">
            {at} に復活
          </div>
        )}
      </div>
    );
  }
  return <Chip tone="muted">不明</Chip>;
}

type SaveLabel = (pc: string, label: string) => Promise<void>;

/** PC の名前の欄。ラベルがあれば大きく出し、鉛筆で付ける・直す・外す（空で保存） */
function PcNameCell({ row, onSave }: { row: PcRow; onSave: SaveLabel }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(row.label ?? "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const start = () => {
    setText(row.label ?? "");
    setError(null);
    setEditing(true);
  };
  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await onSave(row.labelKey, text);
      setEditing(false);
    } catch (e) {
      setError(String(e));
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <div className="min-w-[180px]">
        <div className="flex items-center gap-1">
          <input
            autoFocus
            aria-label={`${row.pc} のラベル`}
            className="h-7 w-40 rounded border border-border-strong bg-transparent px-2 text-sm text-fg-1 outline-none focus:border-fg-2"
            value={text}
            maxLength={40}
            placeholder="例: 本社のメイン"
            disabled={saving}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing) return;
              if (event.key === "Enter") void save();
              if (event.key === "Escape") setEditing(false);
            }}
          />
          <Button
            variant="neutral"
            size="icon-compact"
            title="保存"
            disabled={saving}
            onClick={() => void save()}
          >
            <Check className="h-4 w-4" />
          </Button>
          <Button
            variant="neutral"
            size="icon-compact"
            title="やめる"
            disabled={saving}
            onClick={() => setEditing(false)}
          >
            <X className="h-4 w-4" />
          </Button>
        </div>
        <div className="mt-0.5 text-xs text-fg-3">
          空で保存するとラベルを外します。全 PC に同じラベルが出ます
        </div>
        {error && (
          <div className="mt-0.5 text-xs text-danger-text">{error}</div>
        )}
      </div>
    );
  }

  const sub = [row.label ? row.pc : null, row.displayName]
    .filter(Boolean)
    .join(" ・ ");
  return (
    <div className="group">
      <div className="flex items-center gap-1.5 whitespace-nowrap font-medium text-fg-1">
        {row.label ?? row.pc}
        {row.isThisPc && <Chip tone="info">この PC</Chip>}
        {row.online === false && <Chip tone="warn">オフライン</Chip>}
        <button
          type="button"
          title={row.label ? "ラベルを直す" : "ラベルを付ける"}
          aria-label={`${row.pc} のラベルを${row.label ? "直す" : "付ける"}`}
          className="rounded p-0.5 text-fg-3 hover:bg-subtle hover:text-fg-1"
          onClick={start}
        >
          <Pencil className="h-3.5 w-3.5" />
        </button>
      </div>
      {sub && <div className="whitespace-nowrap text-xs text-fg-3">{sub}</div>}
    </div>
  );
}

function PcTable({
  rows,
  now,
  onSaveLabel,
  onRemove,
}: {
  rows: PcRow[];
  now: number;
  onSaveLabel: SaveLabel;
  onRemove: (row: PcRow) => void;
}) {
  const { sort, toggle, reset } = useTableSort("pc", PC_COLUMNS);
  const shown = sort
    ? sortRows(rows, (row) => pcSortValue(row, sort.key, now), sort.dir)
    : rows;
  return (
    <div>
      <SortCaption
        title="PC ごと"
        baseOrder="この PC → 名前の順 → アプリの無い PC → 止まっているかもしれない PC"
        columns={PC_COLUMNS}
        sort={sort}
        onReset={reset}
      />
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <SortHeaderRow columns={PC_COLUMNS} sort={sort} onToggle={toggle} />
          </thead>
          <tbody>
            {shown.map((row) => {
              const weeklyPassed = isPast(row.current?.weeklyResetsAt, now);
              const dash = <span className="text-fg-3">—</span>;
              return (
                <tr
                  key={row.pc}
                  className="border-b border-border last:border-0 align-top"
                >
                  <td className="py-2 pr-3">
                    <PcNameCell row={row} onSave={onSaveLabel} />
                  </td>
                  <td className="py-2 pr-3 text-fg-1">
                    {row.noApp ? (
                      <span className="text-fg-3">
                        アプリ未導入（アカウント不明）
                      </span>
                    ) : (
                      (row.currentLabel ?? (
                        <span className="text-fg-3">ログインなし</span>
                      ))
                    )}
                  </td>
                  <td className="py-2 pr-3">
                    {row.noApp ? (
                      dash
                    ) : (
                      <>
                        {weeklyPassed ? "0%" : pct(row.current?.weeklyPct)}
                        <Bar
                          value={
                            weeklyPassed ? 0 : (row.current?.weeklyPct ?? null)
                          }
                        />
                      </>
                    )}
                  </td>
                  <td className="py-2 pr-3">
                    <ResetCell
                      resetsAt={row.current?.weeklyResetsAt ?? null}
                      passed={weeklyPassed}
                      now={now}
                    />
                  </td>
                  <td className="py-2 pr-3">
                    {row.currentAccount ? (
                      <ResetCreditsCell
                        left={row.resetCredits}
                        expiresAt={row.resetCreditsExpiresAt}
                        inUse
                      />
                    ) : (
                      dash
                    )}
                  </td>
                  <td className="py-2 whitespace-nowrap">
                    {row.updatedAt == null ? (
                      dash
                    ) : appSeemsStopped(row) ? (
                      <Chip tone="warn">
                        {formatAgo(row.updatedAt, now)}
                        （アプリが止まっているかも）
                      </Chip>
                    ) : (
                      <span className="text-fg-2">
                        {formatAgo(row.updatedAt, now)}
                      </span>
                    )}
                    {row.stale && !row.isThisPc && (
                      <button
                        type="button"
                        aria-label={`${row.label ?? row.pc}（${formatAgo(row.updatedAt, now)}に更新）を一覧から外す`}
                        className="mt-1 block rounded text-xs text-fg-3 underline underline-offset-2 hover:text-fg-1 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                        onClick={() => onRemove(row)}
                      >
                        一覧から外す
                      </button>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** 一覧から切り替える時に要るもの（無ければ「この PC で」の欄を出さない） */
interface Switching {
  thisPc: string;
  currentAccount: string | null;
  registered: Set<string>;
  switching: string | null;
  onSwitch: SwitchTo;
  onLogin: LoginFor;
  loginBusy: boolean;
}

function AccountTable({
  rows,
  now,
  display,
  switching,
}: {
  rows: AccountRow[];
  now: number;
  display: (pc: string) => string;
  switching: Switching | null;
}) {
  const columns = switching
    ? ACCOUNT_COLUMNS
    : ACCOUNT_COLUMNS.filter(({ key }) => key !== "switch");
  const { sort, toggle, reset } = useTableSort("account", ACCOUNT_COLUMNS);
  const shown = sort
    ? sortRows(
        rows,
        (row) => accountSortValue(row, sort.key, switching, display),
        sort.dir,
      )
    : rows;
  return (
    <div>
      <SortCaption
        title="アカウントごと"
        baseOrder="この PC で使用中 → 空き → ほかの PC が使用中 → 上限 → 不明。空きは使用率の低い順、上限は早く復活する順"
        columns={columns}
        sort={sort}
        onReset={reset}
      />
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <SortHeaderRow columns={columns} sort={sort} onToggle={toggle} />
          </thead>
          <tbody>
            {shown.map((row) => (
              <tr
                key={row.id}
                className="border-b border-border last:border-0 align-top"
              >
                <td className="py-2 pr-3">
                  <div className="font-medium text-fg-1">{row.label}</div>
                  {row.reauthOn.length > 0 && (
                    <div className="text-xs text-warning-text">
                      再ログインが必要: {row.reauthOn.map(display).join("、")}
                    </div>
                  )}
                </td>
                <td className="py-2 pr-3">
                  <StateCell row={row} now={now} />
                </td>
                {switching && (
                  <td className="py-2 pr-3">
                    <SwitchCell
                      row={row}
                      thisPc={switching.thisPc}
                      isCurrent={row.id === switching.currentAccount}
                      registered={switching.registered.has(row.id)}
                      switching={switching.switching}
                      onSwitch={switching.onSwitch}
                      onLogin={switching.onLogin}
                      loginBusy={switching.loginBusy}
                      display={display}
                    />
                  </td>
                )}
                <td className="py-2 pr-3">
                  {row.usedBy.length > 0 ? (
                    <div className="flex flex-wrap gap-1">
                      {row.usedBy.map((pc) => (
                        <span key={pc} title={pc}>
                          <Chip tone="info">{display(pc)}</Chip>
                        </span>
                      ))}
                    </div>
                  ) : (
                    <span className="text-fg-3">—</span>
                  )}
                </td>
                <td className="py-2 pr-3">
                  {pct(row.weeklyPct)}
                  <Bar value={row.weeklyPct} />
                </td>
                <td className="py-2 pr-3">
                  <ResetCell
                    resetsAt={row.weeklyResetsAt}
                    passed={row.weeklyResetPassed}
                    now={now}
                  />
                </td>
                <td className="py-2 pr-3 whitespace-nowrap">
                  {pct(row.sessionPct)}
                  {row.sessionResetsAt &&
                    row.sessionPct != null &&
                    row.sessionPct > 0 && (
                      <div className="text-xs text-fg-3">
                        {formatWeekdayFirst(row.sessionResetsAt)}
                      </div>
                    )}
                </td>
                <td className="py-2 pr-3 whitespace-nowrap">
                  <ResetCreditsCell
                    left={row.resetCredits}
                    expiresAt={row.resetCreditsExpiresAt}
                    inUse={row.usedBy.length > 0}
                  />
                </td>
                <td className="py-2 whitespace-nowrap text-xs text-fg-3">
                  {formatAgo(row.queriedAt, now) ?? "—"}
                  {row.source && <div>{row.source}</div>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export interface PcStatusPanelProps {
  /** この PC の Claude のカードと、カードの「使用」と同じ切り替え。渡すと一覧から切り替えられる */
  switcher?: {
    providers: Record<string, Provider>;
    onSwitch: (provider: Provider) => unknown;
  };
}

export function PcStatusPanel({ switcher }: PcStatusPanelProps = {}) {
  const [now, setNow] = useState(() => Date.now());
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [open, setOpen] = useState(true);
  const [progress, setProgress] = useState<{
    done: number;
    total: number;
  } | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  const queryClient = useQueryClient();
  const query = useQuery({
    queryKey: PC_STATUS_QUERY_KEY,
    queryFn: pcStatusApi.sync,
    refetchInterval: 5 * 60_000,
    refetchOnWindowFocus: true,
    staleTime: 60_000,
  });
  const board = query.data;
  const pcRows = useMemo(
    () => (board ? buildPcRows(board, now) : []),
    [board, now],
  );
  const accountRows = useMemo(
    () => (board ? buildAccountRows(board, now) : []),
    [board, now],
  );
  const availableCount = accountRows.filter(
    (row) => row.state === "available",
  ).length;

  /** この PC に登録されたアカウントの使用率を 1 つずつ取り直してから同期する */
  const refreshAll = async () => {
    const mine = board?.pcs.find((pc) => pc.pc === board.thisPc);
    const ids = mine?.accounts.map((account) => account.id) ?? [];
    setProgress({ done: 0, total: ids.length });
    for (let i = 0; i < ids.length; i += 1) {
      try {
        await subscriptionApi.getClaudeAccountQuota(ids[i]);
      } catch {
        // 取れないアカウントは飛ばす（再ログインが要る等。一覧に出る）
      }
      setProgress({ done: i + 1, total: ids.length });
    }
    setProgress(null);
    await query.refetch();
  };

  const busy = query.isFetching || progress !== null;

  /** ラベルを共有に書き、一覧とカードへすぐ反映する（同期し直さない） */
  const saveLabel = async (pc: string, label: string) => {
    const labels = await pcStatusApi.setLabel(pc, label);
    queryClient.setQueryData<PcStatusBoard>(PC_STATUS_QUERY_KEY, (old) =>
      old ? { ...old, labels } : old,
    );
  };
  const display = (pc: string) => (board ? pcDisplay(board, pc) : pc);

  // 長く更新の無い PC を外す。確かめの窓を出してから、共有のその PC の file を消す
  const [removing, setRemoving] = useState<PcRow | null>(null);
  const [removePending, setRemovePending] = useState(false);
  const removePc = async () => {
    if (!removing || removing.updatedAt == null) return;
    const { pc, updatedAt } = removing;
    setRemovePending(true);
    try {
      await pcStatusApi.remove(pc, updatedAt);
      // 外す前に始まった同期が後から返り、外した行を戻さないように
      await queryClient.cancelQueries({ queryKey: PC_STATUS_QUERY_KEY });
      queryClient.setQueryData<PcStatusBoard>(PC_STATUS_QUERY_KEY, (old) =>
        old ? { ...old, pcs: old.pcs.filter((item) => item.pc !== pc) } : old,
      );
      toast.success("一覧から外しました");
    } catch (error) {
      toast.error(String(error));
      // 更新があって断られた時は、今の状況を出す
      void query.refetch();
    } finally {
      setRemovePending(false);
      setRemoving(null);
    }
  };

  // 一覧からの切り替え: アカウントを結び付けたカードへ、カードの「使用」と同じ切り替えをする
  const byAccount = useMemo(
    () => (switcher ? accountProviders(switcher.providers) : null),
    [switcher?.providers],
  );
  const switchTo: SwitchTo = async (accountId) => {
    const provider = byAccount?.get(accountId);
    if (!switcher || !provider) return;
    setSwitchingId(accountId);
    try {
      await switcher.onSwitch(provider);
    } finally {
      setSwitchingId(null);
      // 失敗はカードの切り替えと同じ通知が出る。どちらでも、この PC の今のアカウントを読み直して書き出す
      await query.refetch();
    }
  };
  // 未登録のアカウント: ブラウザでログインして登録し、カードができたらそのカードへ切り替える
  const [waitingCard, setWaitingCard] = useState<LoginTarget | null>(null);
  const login = useLoginToUse((target) => {
    if (target.use) setWaitingCard(target);
    else void query.refetch();
  });
  /** メールアドレスをコピーできたアカウント（ログインの案内にも出す） */
  const [copiedFor, setCopiedFor] = useState<string | null>(null);
  const loginFor: LoginFor = (row, use) => {
    setCopiedFor(null);
    // ブラウザのログインの画面に貼れるように。失敗してもログインは止めない
    if (row.email) {
      copyText(row.email).then(
        () => {
          setCopiedFor(row.id);
          toast.success("メールアドレスをコピーしました");
        },
        () => toast.warning("メールアドレスをコピーできませんでした"),
      );
    }
    login.start({ id: row.id, label: row.label, use });
  };
  useEffect(() => {
    if (!waitingCard || !byAccount?.has(waitingCard.id)) return;
    const id = waitingCard.id;
    setWaitingCard(null);
    void switchTo(id);
    // switchTo は描くたびに作り直すので依存に入れない（カードができた時に 1 回だけ呼ぶ）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitingCard, byAccount]);

  const thisPcStatus = board?.pcs.find((pc) => pc.pc === board.thisPc);
  const currentAccount = thisPcStatus?.currentAccount ?? null;
  const currentRow =
    accountRows.find((row) => row.id === currentAccount) ?? null;
  const switching: Switching | null =
    board && byAccount
      ? {
          thisPc: board.thisPc,
          currentAccount,
          registered: new Set(byAccount.keys()),
          switching: switchingId,
          onSwitch: switchTo,
          onLogin: loginFor,
          loginBusy: login.busy || waitingCard !== null,
        }
      : null;
  // 勧めるのは切り替えるだけで済むアカウントを先に。無ければログインして使うアカウント
  const suggestion =
    switching && shouldSuggestSwitch(currentRow)
      ? (pickSwitchTarget(accountRows, switching.thisPc, currentAccount, (id) =>
          switching.registered.has(id),
        ) ??
        pickSwitchTarget(
          accountRows,
          switching.thisPc,
          currentAccount,
          () => true,
        ))
      : null;

  return (
    <section className="rounded-xl border border-border bg-surface p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <button
          type="button"
          className="flex items-center gap-2 text-left"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? (
            <ChevronUp className="h-4 w-4 text-fg-3" />
          ) : (
            <ChevronDown className="h-4 w-4 text-fg-3" />
          )}
          <span className="text-base font-semibold text-fg-1">
            PC とアカウント
          </span>
          {board && (
            <span className="text-xs text-fg-3">
              使える {availableCount} / {accountRows.length} アカウント ・{" "}
              {pcRows.length} 台
            </span>
          )}
        </button>
        <div className="flex items-center gap-2">
          {progress && (
            <span className="text-xs text-fg-3">
              使用率を取得中 {progress.done}/{progress.total}
            </span>
          )}
          <Button
            variant="neutral"
            size="compact"
            disabled={busy || !board}
            onClick={refreshAll}
          >
            全アカウントを取り直す
          </Button>
          <Button
            variant="neutral"
            size="icon-compact"
            disabled={busy}
            onClick={() => void query.refetch()}
            title="同期"
          >
            <RefreshCw
              className={`h-4 w-4 ${query.isFetching ? "animate-spin" : ""}`}
            />
          </Button>
        </div>
      </div>

      {open && (
        <div className="mt-3 space-y-4">
          {query.error && (
            <div className="rounded bg-danger-soft px-3 py-2 text-sm text-danger-text">
              読み込めませんでした: {String(query.error)}
            </div>
          )}
          {board?.error && (
            <div className="rounded bg-warning-soft px-3 py-2 text-sm text-warning-text">
              ほかの PC との共有ができていません（この PC の分だけ表示）:{" "}
              {board.error}
            </div>
          )}
          {!board && query.isLoading && (
            <div className="text-sm text-fg-3">読み込み中…</div>
          )}
          {board && (
            <>
              {switching && (
                <LoginToUseBar
                  login={login}
                  waitingCard={waitingCard?.label ?? null}
                  emailCopied={
                    login.target !== null && login.target.id === copiedFor
                  }
                />
              )}
              {suggestion && (
                <SwitchSuggestion
                  needsLogin={!switching?.registered.has(suggestion.row.id)}
                  onLogin={loginFor}
                  loginBusy={switching?.loginBusy ?? false}
                  current={currentRow}
                  currentLabel={
                    pcRows.find((row) => row.isThisPc)?.currentLabel ?? null
                  }
                  target={suggestion}
                  switching={switchingId}
                  onSwitch={switchTo}
                  display={display}
                />
              )}
              <PcTable
                rows={pcRows}
                now={now}
                onSaveLabel={saveLabel}
                onRemove={setRemoving}
              />
              <ConfirmDialog
                isOpen={removing !== null}
                title="一覧から外しますか？"
                message={
                  removing
                    ? `${removing.label ?? removing.pc}（PC 名 ${removing.pc}・最終更新 ${formatAgo(removing.updatedAt, now)}）を、全 PC の一覧から外します。\nその PC でアプリがまた動けば、一覧に戻ります。`
                    : ""
                }
                confirmText="外す"
                cancelText="やめる"
                pending={removePending}
                onConfirm={() => void removePc()}
                onCancel={() => setRemoving(null)}
              />
              <AccountTable
                rows={accountRows}
                now={now}
                display={display}
                switching={switching}
              />
              <div className="text-xs text-fg-3">
                この PC: {display(board.thisPc)} ・ 共有先: {board.repo}
                （非公開）
                {board.published ? " ・ この PC の状況を書き出しました" : ""}
                。時刻はこの PC
                の時間帯。リセット券は取得できたアカウントだけ数を表示します。
                {switching &&
                  "「この PC で使う」はカードの「使用」と同じ切り替えです。切り替えた後に起動した Claude Code から、そのアカウントを使います（開いている Claude Code は起動し直してください）。"}
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
