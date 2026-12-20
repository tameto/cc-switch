/** BLUEISH 版: Claude Code 専用。表示するアプリを Claude だけにする。 */
import type { AppId } from "@/lib/api/types";
import type { VisibleApps } from "@/types";

export const ONLY_APP: AppId = "claude";

export function claudeOnlyVisibleApps(all: VisibleApps): VisibleApps {
  return Object.fromEntries(
    Object.keys(all).map((app) => [app, app === ONLY_APP]),
  ) as VisibleApps;
}
