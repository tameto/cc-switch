/**
 * BLUEISH 版: アカウントのカードに、そのアカウントを今使っている PC のラベルを出す。
 * 「PC とアカウント」の一覧が取ったデータを読むだけで、自分では同期しない。
 */
import { useQuery } from "@tanstack/react-query";
import { Monitor } from "lucide-react";
import { PC_STATUS_QUERY_KEY, pcStatusApi, pcsUsingAccount } from "./pcStatus";

export function AccountPcChips({ accountId }: { accountId: string | null }) {
  const { data } = useQuery({
    queryKey: PC_STATUS_QUERY_KEY,
    queryFn: pcStatusApi.sync,
    enabled: false,
  });
  const pcs = pcsUsingAccount(data, accountId);
  return (
    <>
      {pcs.map((pc) => (
        <span
          key={pc.pc}
          title={`${pc.pc} で使用中`}
          className={
            "inline-flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-1.5 text-badge " +
            (pc.isThisPc
              ? "bg-direct-soft text-direct-text"
              : "border border-border-strong text-fg-2")
          }
        >
          <Monitor className="h-3 w-3" aria-hidden />
          {pc.display}
        </span>
      ))}
    </>
  );
}
