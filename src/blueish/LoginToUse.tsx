/**
 * BLUEISH 版: この PC に未登録のアカウントを、一覧から「ログインして使う」。
 * アカウントの追加は授権中心の「追加」と同じ（`claude auth login` を別の置き場で流し、ブラウザで
 * ログインする）。追加されたアカウントには公式のカードが自動ででき、そのカードへ切り替える。
 */
import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { ClaudePasteCode } from "@/components/providers/forms/ClaudeOfficialSection";
import { useManagedAuth } from "@/components/providers/forms/hooks/useManagedAuth";
import { settingsApi } from "@/lib/api";

export interface LoginTarget {
  id: string;
  label: string;
  /** ログインが済んだらこの PC で使う（上限のアカウントは登録だけ） */
  use: boolean;
}

interface Mismatch {
  want: string;
  got: string;
}

/**
 * ログインの状態を 1 つだけ持つ（一覧の行ごとには持たない）。ログインしたアカウントが頼んだ行と
 * 同じなら `onLoggedIn` を呼ぶ。違うアカウントでログインした時は、その旨を帯に出す
 * （違うアカウントも登録はされる）。
 */
export function useLoginToUse(onLoggedIn: (target: LoginTarget) => void) {
  const queryClient = useQueryClient();
  const [target, setTarget] = useState<LoginTarget | null>(null);
  const [mismatch, setMismatch] = useState<Mismatch | null>(null);
  const targetRef = useRef(target);
  targetRef.current = target;
  const onLoggedInRef = useRef(onLoggedIn);
  onLoggedInRef.current = onLoggedIn;

  const auth = useManagedAuth("claude_official", undefined, undefined, {
    onLoginComplete: (account) => {
      const want = targetRef.current;
      setTarget(null);
      // 追加したアカウントのカードは後ろ側で自動でできる。一覧を読み直して拾う
      void queryClient.invalidateQueries({ queryKey: ["providers", "claude"] });
      if (!want) return;
      if (account.id === want.id) onLoggedInRef.current(want);
      else setMismatch({ want: want.label, got: account.login });
    },
  });

  const start = (next: LoginTarget) => {
    setMismatch(null);
    setTarget(next);
    auth.addAccount();
  };
  const cancel = () => {
    auth.cancelAuth();
    setTarget(null);
  };
  return {
    target,
    mismatch,
    dismissMismatch: () => setMismatch(null),
    start,
    cancel,
    busy: target !== null,
    auth,
  };
}

export type LoginToUse = ReturnType<typeof useLoginToUse>;

/** ログインの最中・終わった後の案内（一覧の上に出す） */
export function LoginToUseBar({
  login,
  waitingCard,
  emailCopied,
}: {
  login: LoginToUse;
  /** ログインは済み、カードができるのを待って切り替える */
  waitingCard: string | null;
  /** ログインするアカウントのメールアドレスをクリップボードへ入れられた */
  emailCopied: boolean;
}) {
  const { target, mismatch, auth } = login;
  if (target) {
    const uri = auth.deviceCode?.verification_uri;
    return (
      <div className="space-y-2 rounded bg-subtle px-3 py-2 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="text-fg-1">
            {auth.pollingState === "error" && auth.error ? (
              <span className="text-danger-text">
                ログインできませんでした: {auth.error}
              </span>
            ) : auth.isPolling ? (
              <>
                ブラウザで <b>{target.label}</b>{" "}
                のアカウントでログインしてください。
                {target.use
                  ? "終わると、この PC の Claude Code をこのアカウントに切り替えます。"
                  : "終わると、この PC に登録します（上限なので切り替えはしません）。"}
                ブラウザで別のアカウントに入っている時は、先にそちらでログアウトするか切り替えてください。
                {emailCopied &&
                  "メールアドレスはコピー済みです。ログインの画面で貼り付けられます。"}
              </>
            ) : (
              "ログインの準備中…"
            )}
          </div>
          <div className="flex gap-1">
            {uri && (
              <Button
                variant="neutral"
                size="compact"
                onClick={() => void settingsApi.openExternal(uri)}
              >
                ログインの画面を開く
              </Button>
            )}
            <Button variant="quiet" size="compact" onClick={login.cancel}>
              やめる
            </Button>
          </div>
        </div>
        {auth.deviceCode && !auth.deviceCode.user_code && (
          <ClaudePasteCode
            key={auth.deviceCode.device_code}
            flowId={auth.deviceCode.device_code}
          />
        )}
      </div>
    );
  }
  if (mismatch) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-warning-soft px-3 py-2 text-sm text-warning-text">
        <div>
          ログインしたのは {mismatch.got} でした（{mismatch.want}{" "}
          ではありません）。{mismatch.got}
          はこの PC に登録したので、一覧から切り替えられます。{
            mismatch.want
          }{" "}
          を使うには、ブラウザでそのアカウントに入り直してから、もう一度押してください。
        </div>
        <Button variant="quiet" size="compact" onClick={login.dismissMismatch}>
          閉じる
        </Button>
      </div>
    );
  }
  if (waitingCard) {
    return (
      <div className="rounded bg-subtle px-3 py-2 text-sm text-fg-2">
        ログインしました。{waitingCard} のカードができ次第、切り替えます…
      </div>
    );
  }
  return null;
}
