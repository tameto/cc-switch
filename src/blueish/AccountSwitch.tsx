/**
 * BLUEISH 版: 一覧の「この PC で」の欄と、上限が近い時の切り替えのおすすめ。
 * 押すとカードの「使用」と同じ切り替えを行う（どれを勧めるかは [`switchTarget`](./switchTarget.ts)）。
 */
import { useState } from "react";
import { ArrowRightLeft } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { AccountRow } from "./pcStatus";
import type { SwitchTarget } from "./switchTarget";
import { formatWeekdayFirst } from "./time";

export type SwitchTo = (accountId: string) => Promise<void>;

function pct(value: number | null | undefined): string {
  return value == null ? "—" : `${Math.round(value)}%`;
}

/** アカウントの一覧の「この PC で」の欄 */
export function SwitchCell({
  row,
  thisPc,
  isCurrent,
  registered,
  switching,
  onSwitch,
  display,
}: {
  row: AccountRow;
  thisPc: string;
  isCurrent: boolean;
  /** この PC にこのアカウントのカードがある */
  registered: boolean;
  /** 切り替え中のアカウント（無ければ null） */
  switching: string | null;
  onSwitch: SwitchTo;
  display: (pc: string) => string;
}) {
  const [confirming, setConfirming] = useState(false);

  if (isCurrent) {
    return (
      <span className="inline-flex items-center whitespace-nowrap rounded bg-direct-soft px-1.5 py-0.5 text-xs font-medium text-direct-text">
        使用中
      </span>
    );
  }
  if (!registered) {
    return (
      <span
        className="whitespace-nowrap text-xs text-fg-3"
        title="この PC の CC Switch でこのアカウントにログインすると、ここから切り替えられます"
      >
        この PC に未登録
      </span>
    );
  }

  const busy = switching !== null;
  const reauth = row.reauthOn.includes(thisPc);
  const limitedUntil =
    row.state === "limited" ? formatWeekdayFirst(row.availableAt) : null;
  const disabledReason = reauth
    ? "この PC では再ログインが必要です"
    : row.state === "limited"
      ? `上限です${limitedUntil ? `（${limitedUntil} に復活）` : ""}`
      : null;
  const others = row.usedBy.filter((pc) => pc !== thisPc);
  const label = switching === row.id ? "切り替え中…" : "この PC で使う";

  if (confirming && !disabledReason) {
    return (
      <div className="space-y-1">
        <div className="text-xs text-warning-text">
          {others.map(display).join("、")} と共用になります
        </div>
        <div className="flex gap-1">
          <Button
            variant="neutral"
            size="compact"
            disabled={busy}
            onClick={() => {
              setConfirming(false);
              void onSwitch(row.id);
            }}
          >
            共用で使う
          </Button>
          <Button
            variant="quiet"
            size="compact"
            disabled={busy}
            onClick={() => setConfirming(false)}
          >
            やめる
          </Button>
        </div>
      </div>
    );
  }

  return (
    <Button
      variant="neutral"
      size="compact"
      className="whitespace-nowrap"
      disabled={busy || disabledReason !== null}
      title={
        disabledReason ??
        (others.length > 0
          ? `${others.map(display).join("、")} も使用中`
          : "この PC の Claude Code をこのアカウントに切り替えます")
      }
      onClick={() =>
        others.length > 0 ? setConfirming(true) : void onSwitch(row.id)
      }
    >
      {label}
    </Button>
  );
}

/** この PC のアカウントが上限・上限が近い時に、一覧の上に出す切り替えのおすすめ */
export function SwitchSuggestion({
  current,
  currentLabel,
  target,
  switching,
  onSwitch,
  display,
}: {
  current: AccountRow | null;
  currentLabel: string | null;
  target: SwitchTarget;
  switching: string | null;
  onSwitch: SwitchTo;
  display: (pc: string) => string;
}) {
  let reason: string;
  if (!current) {
    reason = currentLabel
      ? `この PC の ${currentLabel} は使用率が分かりません。`
      : "この PC で使っているアカウントが分かりません。";
  } else if (current.state === "limited") {
    const at = formatWeekdayFirst(current.availableAt);
    reason = `この PC の ${current.label} は上限です${at ? `（${at} に復活）` : ""}。`;
  } else {
    const usage =
      (current.sessionPct ?? 0) > (current.weeklyPct ?? 0)
        ? `5時間枠 ${pct(current.sessionPct)}`
        : `週 ${pct(current.weeklyPct)}`;
    reason = `この PC の ${current.label} は ${usage} です。`;
  }
  const { row, shared } = target;
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-warning-soft px-3 py-2 text-sm">
      <div className="text-warning-text">
        {reason}
        使えるアカウント: {row.label}（週 {pct(row.weeklyPct)}
        {shared ? `・${row.usedBy.map(display).join("、")} と共用` : ""}）
      </div>
      <Button
        variant="neutral"
        size="compact"
        disabled={switching !== null}
        onClick={() => void onSwitch(row.id)}
      >
        <ArrowRightLeft className="mr-1 h-3.5 w-3.5" aria-hidden />
        {switching === row.id ? "切り替え中…" : `${row.label} に切り替える`}
      </Button>
    </div>
  );
}
