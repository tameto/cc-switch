/** BLUEISH 版: 押すと並べ替わる見出しと、今の並びの説明 */
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import type { SortColumn, TableSort } from "./tableSort";

const HINT = {
  none: "押すと昇順に並べ替えます",
  asc: "昇順です。押すと降順に並べ替えます",
  desc: "降順です。押すと基本の順に戻します",
};

export function SortHeaderRow<K extends string>({
  columns,
  sort,
  onToggle,
}: {
  columns: SortColumn<K>[];
  sort: TableSort<K> | null;
  onToggle: (key: K) => void;
}) {
  return (
    <tr className="border-b border-border text-left text-xs text-fg-3">
      {columns.map(({ key, label }) => {
        const dir = sort?.key === key ? sort.dir : null;
        const Icon =
          dir === "asc" ? ArrowUp : dir === "desc" ? ArrowDown : ChevronsUpDown;
        return (
          <th
            key={key}
            scope="col"
            aria-sort={
              dir === "asc"
                ? "ascending"
                : dir === "desc"
                  ? "descending"
                  : "none"
            }
            className="py-1 pr-3 font-medium last:pr-0"
          >
            <button
              type="button"
              title={HINT[dir ?? "none"]}
              className={`-mx-1 inline-flex items-center gap-0.5 whitespace-nowrap rounded px-1 py-0.5 hover:bg-subtle hover:text-fg-1 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring ${
                dir ? "text-fg-1" : ""
              }`}
              onClick={() => onToggle(key)}
            >
              {label}
              <Icon
                className={`h-3 w-3 shrink-0 ${dir ? "" : "opacity-50"}`}
                aria-hidden
              />
            </button>
          </th>
        );
      })}
    </tr>
  );
}

/** 表の題。基本の順の説明か、並べ替え中の列と「基本の順に戻す」を添える */
export function SortCaption<K extends string>({
  title,
  baseOrder,
  columns,
  sort,
  onReset,
}: {
  title: string;
  baseOrder: string;
  columns: SortColumn<K>[];
  sort: TableSort<K> | null;
  onReset: () => void;
}) {
  const column = columns.find(({ key }) => key === sort?.key);
  return (
    <div className="mb-1 flex flex-wrap items-center gap-2 text-xs font-medium text-fg-2">
      <span>
        {title}（
        {column
          ? `「${column.label}」の${sort?.dir === "desc" ? "降順" : "昇順"}`
          : baseOrder}
        ）
      </span>
      {column && (
        <button
          type="button"
          className="rounded px-1 text-fg-3 underline underline-offset-2 hover:text-fg-1 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          onClick={onReset}
        >
          基本の順に戻す
        </button>
      )}
    </div>
  );
}
