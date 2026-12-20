import { describe, expect, it } from "vitest";
import { claudeOnlyVisibleApps } from "@/blueish/claudeOnly";
import { DEFAULT_VISIBLE_APPS } from "@/config/appConfig";

describe("claudeOnlyVisibleApps", () => {
  it("Claude だけを表示し、ほかのアプリはすべて隠す", () => {
    const visible = claudeOnlyVisibleApps(DEFAULT_VISIBLE_APPS);
    expect(Object.keys(visible).sort()).toEqual(
      Object.keys(DEFAULT_VISIBLE_APPS).sort(),
    );
    expect(Object.entries(visible).filter(([, shown]) => shown)).toEqual([
      ["claude", true],
    ]);
  });
});
