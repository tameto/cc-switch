# CC Switch BLUEISH 版

[farion1231/cc-switch](https://github.com/farion1231/cc-switch) の fork。Claude Code 専用にして、複数の PC と複数の Claude アカウントの状況を 1 画面で見られるようにしたもの。

## 上流からの変更

| 変更 | 場所 |
| --- | --- |
| Claude Code 専用（ほかのアプリの画面・トレイを出さない） | `src/blueish/claudeOnly.ts`、`src/App.tsx`、`src-tauri/src/tray.rs` |
| 試験の合わせ（App・モード切り替えの試験は Claude 専用の絞りと一覧を外して流す・日本語の直書きの検査から `src/blueish/` を外す・カードの残り時間は読み上げ用の文で確かめる） | `tests/integration/App.test.tsx`、`tests/components/SwitchModePanel.test.tsx`、`tests/config/localeParity.test.ts`、`tests/components/Quota*.test.tsx`、`tests/components/SubscriptionQuotaFooter.test.tsx`、`tests/msw/handlers.ts` |
| proc-macro を strip しない（macOS 27 でビルドが落ちるため） | `src-tauri/Cargo.toml` の `[profile.release.build-override]` |
| 「PC とアカウント」の一覧（どの PC がどのアカウントを使っているか・今使えるアカウント・週の再開の曜日と時刻・リセット券） | `src/blueish/PcStatusPanel.tsx`、`src/blueish/pcStatus.ts`、`src/blueish/time.ts` |
| カードの再開の欄を残り時間（「3d01h」）から曜日と時刻（「金 22:00」）に。残り時間はホバーへ | `src/components/quota/QuotaLines.tsx` の `ResetSlot`、`src/components/settings/auth/AccountQuota.tsx`、`src/index.css`（欄の幅） |
| Tailscale の PC の一覧と突き合わせる（アプリの無い PC・オフラインの PC も行に出す） | `src-tauri/src/services/pc_status.rs` の `tailnet_pcs`、`src/blueish/pcStatus.ts` の `buildPcRows` |
| PC にラベルを付ける（一覧の鉛筆。全 PC で共有）。アカウントのカードに、そのアカウントを使っている PC のラベルを出す | `src/blueish/PcStatusPanel.tsx` の `PcNameCell`、`src/blueish/AccountPcChips.tsx`、`src/components/providers/ProviderCard.tsx`、`pc_status.rs` の `set_label` |
| 一覧から切り替える（アカウントの行の「この PC で使う」。カードの「使用」と同じ切り替え。ほかの PC が使っているアカウントは「共用になります」を出してからもう一度押す。上限・この PC で再ログインが要るアカウントは押せない）。この PC のアカウントが上限か使用率 90% 以上なら、一覧の上に空いているアカウントへの切り替えを出す | `src/blueish/AccountSwitch.tsx`、`src/blueish/switchTarget.ts`、`src/components/providers/mode/SwitchModePanel.tsx`（カードの切り替えを渡す） |
| 未登録・この PC で再ログインが要るアカウントの行に「ログインして使う」（授権中心の「追加」と同じブラウザのログイン → 自動でできる公式のカードへ切り替える。違うアカウントでログインした時はその旨を出す）。週・5時間枠 95% 以上は「ほぼ上限」として上限と同じに扱う | `src/blueish/LoginToUse.tsx`、`src/blueish/AccountSwitch.tsx`、`src/blueish/pcStatus.ts` の `NEARLY_LIMITED_AT_PCT`、`ClaudeOfficialSection.tsx`（`ClaudePasteCode` を export） |
| 「ログインして使う」などログインを始めるボタンで、そのアカウントのメールアドレスをクリップボードへ入れる（失敗してもログインは続ける。メールの分からないアカウントでは入れない） | `src/blueish/PcStatusPanel.tsx` の `loginFor` |
| 2 つの表の並べ替え（見出しを押すたびに 昇順 → 降順 → 基本の順。選んだ並びはその PC に残す）と、基本の順 | `src/blueish/tableSort.ts`、`src/blueish/SortHeader.tsx`、`src/blueish/pcStatus.ts` の `buildPcRows`・`buildAccountRows` |
| 長く更新の無い PC を一覧から外す・名前を替えた PC の前の file を片付ける | `pc_status.rs` の `remove_pc`・`remove_superseded`、`src/blueish/PcStatusPanel.tsx` |
| ほかの PC への入れ方の台本 | `scripts/blueish/install.sh` |
| 各 PC の状況を非公開 repo へ書き出し、全 PC 分を読む | `src-tauri/src/services/pc_status.rs`、`src-tauri/src/commands/pc_status.rs` |
| Claude のリセット券の残りと期限を、Claude Code が `.claude.json` に残した控え（`cachedUsageUtilization.utilization.cedar_ember.grants[]` の `resets_left`・`ends_at`）から読む。通信は足さない・券を使う口は入れない | `src-tauri/src/services/subscription.rs` の `claude_reset_credits`、`pc_status.rs` の `newest_reset_credits`・`carry_over_reset_credits`、`src/blueish/pcStatus.ts` の `latestResetCredits` |
| 公式版と別のアプリにする（名前 `CC Switch BLUEISH`・識別子 `jp.blueish.ccswitch`・自動更新を止める） | `src-tauri/tauri.conf.json`、`src/lib/updater.ts` |

データの置き場（`~/.cc-switch`）は公式版と同じなので、公式版で登録したアカウントをそのまま使える。**公式版と同時に起動しない**（同じデータを 2 つのアプリが書くため）。

## PC の間の共有

- 各 PC のアプリが、5 分ごと（画面を開いている間）に自分の状況を作り、変化があった時か 30 分ごとに非公開 repo の `pcs/<PC 名>.json` へ書く。
- 書くもの: PC 名、使用中のアカウントの key とメール、各アカウントの週・5 時間枠の使用率と再開の時刻、リセット券の数・一番早い期限・取った時刻、使用率の取得時刻、アプリの版。
- 書かないもの: トークン・資格情報・手元の path。
- GitHub へは各 PC でログイン済みの `gh` を使う（アプリはトークンを持たない）。`gh` が無い・ログインしていない時は、その旨を画面に出し、自分の PC の分だけ表示する。
- PC のラベルは同じ repo の `labels.json`（PC 名 → ラベル）。一覧の鉛筆で付ける・直す・外す（空で保存）。どの PC で付けても全 PC に出る。40 文字まで・改行は不可。
- 90 分以上更新の無い PC の行には「一覧から外す」を出す（この PC には出さない）。確かめてから、共有のその PC の file を消す。画面で見ていた時から更新されていれば消さない。その PC のアプリがまた動けば一覧に戻る。Tailscale に見える PC は「アプリ未導入」の行として残る。
- PC の名前（`pcName`・`~/.claude/blueish-pc`・コンピュータ名）を替えると、新しい名前の file に書き始める。前の名前の file は、替えた PC のアプリが次に書き出せた時に自分で消す。消すのは、Tailscale の名前が自分と同じ・file 名が違う・自分より古い・90 分以上更新が無い、を全部満たす物だけ。消した file の名前はアプリの log に残す。Tailscale の無い PC では消さないので、「一覧から外す」を使う。
- Tailscale が入っていれば `tailscale status --json` を読み（ほかの PC へは何も送らない）、Tailscale に見える PC を全部行に出す。アプリの無い PC は「アプリ未導入（アカウント不明）」。アカウントは Tailscale からは分からない。
- 今ログインしているアカウントがアプリに登録されていない PC では、`~/.claude.json` の `oauthAccount`（メール・プラン）と使用率のキャッシュから、そのアカウントだけを書き出す（トークンは読まない）。一覧は、その PC の登録に無いアカウントをほかの PC の登録から引く。
- アプリを起動し直すと起動中に取った使用率が消えるため、新しい値が無いアカウントは前に書き出した値を取得の時刻ごと引き継ぐ。
- リセット券は使用率と別に扱う。使用率だけ新しく取れて券が読めない時は、前に読めた値を取ってから 1 日か一番早い期限まで残す。画面は、券を読めた PC のうち一番新しい値を出す（前の版の PC は空のまま書き出すため）。
- 使用率は新しく取りに行かない。各カードが取った値か Claude Code のキャッシュ（各アカウントの `.claude.json` の `cachedUsageUtilization`）を使う。全アカウントを取り直す時は画面の「全アカウントを取り直す」を押す。

基本の並び順:

- PC ごと: この PC → 表示名の順（数字は数として比べる）→ アプリの無い PC → 「アプリが止まっているかも」の PC。オフラインと分かっている PC は名前の順のまま（ノートを閉じるたびに場所が動かないように）。
- アカウントごと: この PC で使用中 → 使えて空いている → 使えるがほかの PC が使用中（どちらも週の使用率の低い順）→ ほぼ上限・上限（早く復活する順）→ 不明。
- 見出しで並べ替えた時、値の無い行（「—」）はどちら向きでも末尾。

設定（任意）: `~/.cc-switch/blueish.json`

```json
{
  "statusRepo": "tameto/cc-switch-status",
  "pcName": "mac-studio",
  "publish": true
}
```

- `statusRepo` の既定は `tameto/cc-switch-status`（非公開）。
- `pcName` の既定は `~/.claude/blueish-pc` の中身、無ければ macOS のコンピュータ名。
- `publish: false` で書き出しを止める（読むだけ）。

## 各 PC への入れ方

### ビルド済みのアプリを入れる（ふつうはこちら）

Mac Studio でビルドしたアプリを、非公開 repo のリリースに zip で置いてある。各 PC で:

```bash
D=$(mktemp -d) && gh release download <tag> -R tameto/cc-switch-status -p install.sh -D "$D" && bash "$D/install.sh" <tag>
```

- 台本は zip の sha256 と署名を照らし、公式版の CC Switch を終了させ（消さない）、前の BLUEISH 版をごみ箱へ移してから入れる。
- `~/.cc-switch/blueish.json` が無ければ共有先だけを書く。ほかの設定・アカウントの一覧・ログインは移さない（ログインのトークンは各 PC のキーチェーンにあり、写すと秘密を外へ出すうえ、同じトークンを 2 台で使うと更新の時に片方が切れる）。アカウントは各 PC でログインした分が出る。
- 前提: Apple シリコンの Mac、`gh auth login` 済み（`tameto/cc-switch-status` を読み書きできるアカウント）。

新しい版のリリースの作り方（Mac Studio）:

```bash
# ビルドの出力は実行ファイルだけが署名され、アプリ全体の署名が揃わない → 写しに ad-hoc の署名をかけ直してから zip にする
ditto "src-tauri/target/aarch64-apple-darwin/release/bundle/macos/CC Switch BLUEISH.app" "CC Switch BLUEISH.app"
codesign --force --deep -s - "CC Switch BLUEISH.app" && codesign --verify --deep --strict "CC Switch BLUEISH.app"
ditto -c -k --keepParent "CC Switch BLUEISH.app" cc-switch-blueish-macos-arm64.zip
shasum -a 256 cc-switch-blueish-macos-arm64.zip > cc-switch-blueish-macos-arm64.zip.sha256
gh release create <tag> -R tameto/cc-switch-status --title <tag> --notes "<commit>" \
  cc-switch-blueish-macos-arm64.zip cc-switch-blueish-macos-arm64.zip.sha256 scripts/blueish/install.sh
```

### ソースからビルドする

前提: Xcode Command Line Tools、rustup、Node.js 22 と pnpm、`gh auth login` 済み（`tameto/cc-switch-status` を読み書きできるアカウント）。

```bash
git clone https://github.com/tameto/cc-switch.git
cd cc-switch
git switch blueish/claude-code
rustup toolchain install 1.95-aarch64-apple-darwin --profile minimal   # Apple シリコンの Mac
pnpm install --frozen-lockfile
# 上流の CI と同じく --target を付ける。proc-macro を strip しない設定は Cargo.toml の build-override に入れてある
RUSTUP_TOOLCHAIN=1.95-aarch64-apple-darwin pnpm tauri build --target aarch64-apple-darwin --bundles app
# できたもの: src-tauri/target/aarch64-apple-darwin/release/bundle/macos/CC Switch BLUEISH.app
```

公式版を終了してから、できた `.app` を `/Applications` へ置いて起動する。公式版は brew の自動更新を止める（`brew uninstall --cask cc-switch` か、ログイン時の起動を外す）。

## 上流の取り込み

```bash
git fetch upstream --tags
git rebase <新しい上流の tag>   # 例: v4.0.60
```

変更は `src/blueish/`・`src-tauri/src/services/pc_status.rs`・`src-tauri/src/commands/pc_status.rs` にまとめ、上流のファイルへの手入れは小さく保つ。

## 未確認

- Claude のリセット券は、どれかの PC で使用中のアカウントだけ枚数が出る（Mac Studio の使用中のアカウントで確かめた。ほかの PC は新しい版を入れてから確かめる）。アプリが直接聞くと、サーバーは `ineligible_reason: surface`（呼び手が対象外）と断る（2026-12-23）。Claude Code を名乗って聞くことはしない。読めないアカウントの欄には訳を出し、0 枚とは区別する。
- 一覧の「この PC で使う」を本物の画面で押した確かめはしていない（押すとその PC のログインが替わるため）。画面に出ること（使用中・押せる・上限で押せない）は app-20261221-1 で確かめ、押した後の動き（カードと同じ切り替えを呼ぶ・共用の確認・同期し直し）は試験で確かめた。
- 未登録のアカウントはその PC で 1 回ブラウザでログインしてから使う（ログインは PC の間で移さない。「ビルド済みのアプリを入れる」の注）。「ログインして使う」を本物の画面で押した確かめはしていない（ログイン・切り替えは人の作業）。済んだ後の自動の切り替えは試験で確かめた。
- 未登録のまま使っていた Claude Code の元のログインは、ほかのアカウントへ切り替えると CC Switch の暫存に移る（アカウントの一覧には入らない）。戻すには、その行の「ログインして使う」でもう一度ログインする。
