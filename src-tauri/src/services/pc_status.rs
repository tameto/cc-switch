//! BLUEISH 版: 各 PC の Claude Code の状況を、秘密を載せずに非公開の GitHub repo へ PC ごとの
//! JSON で書き出し、全 PC 分を読む。どの PC がどのアカウントを使っているか・週の使用率・再開の
//! 時刻・リセット券の残りを、どの PC からも見られるようにするため。
//!
//! - 書くもの: PC 名、使用中のアカウントの key とメール、各アカウントの使用率と再開の時刻、
//!   リセット券の数、取得時刻、アプリの版。
//! - 書かないもの: トークン・資格情報・手元の path。
//! - GitHub へは各 PC でログイン済みの `gh` で書く。CC Switch 自身はトークンを持たない。
//! - 置き場は `~/.cc-switch/blueish.json` の `statusRepo`（既定 [`DEFAULT_STATUS_REPO`]）の
//!   `pcs/<PC 名>.json`。PC 名は `pcName` → `~/.claude/blueish-pc` → コンピュータ名の順。

use std::collections::BTreeMap;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

use base64::Engine;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::services::subscription::SubscriptionQuota;

pub const DEFAULT_STATUS_REPO: &str = "tameto/cc-switch-status";
const STATUS_DIR: &str = "pcs";
/// 中身が変わらなくても、これだけ経ったら書き直す（「この PC は動いている」の印）。
const HEARTBEAT_MS: i64 = 30 * 60 * 1000;
/// これだけ書き出しが無ければ止まっているとみなす（画面の `STALE_AFTER_MS` と同じ）。
/// 動いている PC の状況を消さないよう、これより新しい file は消さない。
const STALE_MS: i64 = 90 * 60 * 1000;
const GH_TIMEOUT: Duration = Duration::from_secs(25);
const CONFIG_FILE: &str = "blueish.json";

/// 新しく読めないリセット券を、前の書き出しから引き継ぐ長さ
const RESET_CREDITS_KEEP_MS: i64 = 24 * 60 * 60 * 1000;

/// `~/.cc-switch/blueish.json`
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalConfig {
    pub status_repo: Option<String>,
    pub pc_name: Option<String>,
    /// false で書き出しを止める（読むだけ）
    pub publish: Option<bool>,
}

/// 1 アカウントの使用状況（秘密は含めない）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountUsage {
    /// `accountUuid:organizationUuid`
    pub id: String,
    pub email: Option<String>,
    pub plan: Option<String>,
    /// 週（全モデル）の使用率 0–100
    pub weekly_pct: Option<f64>,
    pub weekly_resets_at: Option<String>,
    /// 5 時間枠の使用率 0–100
    pub session_pct: Option<f64>,
    pub session_resets_at: Option<String>,
    /// リセット券の残り。None は「取れていない」（0 枚とは別）
    pub reset_credits: Option<usize>,
    /// リセット券のうち一番早い期限（ISO 8601）。前の版の書き出しには無い
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset_credits_expires_at: Option<String>,
    /// リセット券を取った時刻（Unix ミリ秒）。使用率だけ新しく取れることがあるので別に持つ
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reset_credits_at: Option<i64>,
    pub requires_reauth: bool,
    /// 使用率を取った時刻（Unix ミリ秒）
    pub queried_at: Option<i64>,
}

/// 1 台の PC の状況
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PcStatus {
    pub pc: String,
    /// 書き出した時刻（Unix ミリ秒）
    pub updated_at: i64,
    pub app_version: String,
    /// 今この PC の Claude Code がログインしているアカウントの key
    pub current_account: Option<String>,
    pub accounts: Vec<AccountUsage>,
    /// この PC の Tailscale の名前（DNS 名の先頭、例 `mac-studio`）。Tailscale の一覧と突き合わせる
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tailnet_name: Option<String>,
}

/// Tailscale に見える 1 台。アカウントは分からない（台数とオンラインかどうかだけ）
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TailnetPc {
    /// DNS 名の先頭（例 `macbook-sub-note1`）
    pub name: String,
    /// Tailscale の機器名（例 `MacBook Pro (3)`）
    pub display_name: String,
    pub os: Option<String>,
    pub online: bool,
    pub is_self: bool,
    /// オフラインの時、最後に見えた時刻（ISO 8601）
    pub last_seen: Option<String>,
}

/// 画面に返す全 PC の状況
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PcStatusBoard {
    pub this_pc: String,
    pub repo: String,
    pub pcs: Vec<PcStatus>,
    /// 今回この PC の状況を書き出したか
    pub published: bool,
    /// gh が無い・ログインしていない等。この時も自分の PC の分は `pcs` に入れて返す
    pub error: Option<String>,
    /// Tailscale に見える PC（Tailscale が無い・止まっている時は空）
    pub tailnet: Vec<TailnetPc>,
    /// PC の名前 → 人が付けたラベル（共有 repo の `labels.json`。どの PC からでも直せる）
    pub labels: BTreeMap<String, String>,
}

/// 集めるもとになる、この PC の 1 アカウント
#[derive(Debug, Clone)]
pub struct LocalAccount {
    pub id: String,
    pub email: Option<String>,
    pub plan: Option<String>,
    pub requires_reauth: bool,
    /// アプリが今回の起動中に取った使用率（成功したものだけ）
    pub live_quota: Option<SubscriptionQuota>,
    /// Claude Code が `.claude.json` にキャッシュした使用率（`/api/oauth/usage` の返り）と取得時刻
    pub cached_usage: Option<(Value, i64)>,
}

pub fn load_config(data_dir: &Path) -> LocalConfig {
    std::fs::read(data_dir.join(CONFIG_FILE))
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

pub fn status_repo(config: &LocalConfig) -> String {
    config
        .status_repo
        .as_deref()
        .map(str::trim)
        .filter(|repo| !repo.is_empty())
        .unwrap_or(DEFAULT_STATUS_REPO)
        .to_string()
}

/// PC 名: 設定 → `~/.claude/blueish-pc` → コンピュータ名 → ホスト名
pub fn pc_name(config: &LocalConfig) -> String {
    if let Some(name) = config.pc_name.as_deref().map(str::trim) {
        if !name.is_empty() {
            return name.to_string();
        }
    }
    if let Some(home) = dirs::home_dir() {
        if let Ok(text) = std::fs::read_to_string(home.join(".claude").join("blueish-pc")) {
            let text = text.trim();
            if !text.is_empty() {
                return text.to_string();
            }
        }
    }
    // macOS のコンピュータ名（scutil が無い OS では飛ばす）
    let scutil = Path::new("/usr/sbin/scutil");
    if scutil.is_file() {
        if let Ok(out) = Command::new(scutil)
            .args(["--get", "ComputerName"])
            .stdin(Stdio::null())
            .output()
        {
            let name = String::from_utf8_lossy(&out.stdout).trim().to_string();
            if out.status.success() && !name.is_empty() {
                return name;
            }
        }
    }
    std::env::var("HOSTNAME")
        .ok()
        .map(|name| name.trim().to_string())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "unknown-pc".to_string())
}

/// PC 名 → repo の中の file 名。英数字・`-`・`_`・`.` 以外は `-` に寄せ、残らなければ hash で。
pub fn file_name_for(pc: &str) -> String {
    let mut out = String::new();
    for ch in pc.chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '.' {
            out.push(ch.to_ascii_lowercase());
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    let trimmed = out.trim_matches(|c| c == '-' || c == '.');
    if trimmed.is_empty() {
        // FNV-1a: 日本語だけの名前でも PC ごとに別の file になる
        let mut hash: u64 = 0xcbf29ce484222325;
        for byte in pc.as_bytes() {
            hash ^= u64::from(*byte);
            hash = hash.wrapping_mul(0x100000001b3);
        }
        format!("pc-{hash:016x}.json")
    } else {
        format!("{trimmed}.json")
    }
}

fn tier<'a>(
    quota: &'a SubscriptionQuota,
    name: &str,
) -> Option<&'a crate::services::subscription::QuotaTier> {
    quota.tiers.iter().find(|tier| tier.name == name)
}

/// この PC の状況を組み立てる。使用率はアプリが今回取ったもの、無ければ Claude Code のキャッシュ。
pub fn collect(
    pc: &str,
    current_account: Option<String>,
    accounts: Vec<LocalAccount>,
    now_ms: i64,
) -> PcStatus {
    let mut list: Vec<AccountUsage> = accounts
        .into_iter()
        .map(|account| {
            let from_cache = account.cached_usage.as_ref().map(|(utilization, at)| {
                (
                    crate::services::subscription::parse_claude_quota(utilization),
                    *at,
                )
            });
            let reset = newest_reset_credits(
                [
                    account
                        .live_quota
                        .as_ref()
                        .map(|q| (q, q.queried_at.unwrap_or(0))),
                    from_cache.as_ref().map(|(q, at)| (q, *at)),
                ],
                now_ms,
            );
            let (quota, queried_at) = match (account.live_quota, from_cache) {
                (Some(live), Some((cached, cached_at)))
                    if cached_at > live.queried_at.unwrap_or(0) =>
                {
                    (Some(cached), Some(cached_at))
                }
                (Some(live), _) => {
                    let at = live.queried_at;
                    (Some(live), at)
                }
                (None, Some((cached, at))) => (Some(cached), Some(at)),
                (None, None) => (None, None),
            };
            let weekly = quota.as_ref().and_then(|q| tier(q, "seven_day"));
            let session = quota.as_ref().and_then(|q| tier(q, "five_hour"));
            AccountUsage {
                id: account.id,
                email: account.email,
                plan: account.plan,
                weekly_pct: weekly.map(|t| t.utilization),
                weekly_resets_at: weekly.and_then(|t| t.resets_at.clone()),
                session_pct: session.map(|t| t.utilization),
                session_resets_at: session.and_then(|t| t.resets_at.clone()),
                reset_credits: reset.as_ref().map(|(left, _, _)| *left),
                reset_credits_expires_at: reset.as_ref().and_then(|(_, first, _)| first.clone()),
                reset_credits_at: reset.map(|(_, _, at)| at),
                requires_reauth: account.requires_reauth,
                queried_at,
            }
        })
        .collect();
    list.sort_by(|a, b| a.email.cmp(&b.email).then_with(|| a.id.cmp(&b.id)));
    PcStatus {
        pc: pc.to_string(),
        updated_at: now_ms,
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        current_account,
        accounts: list,
        tailnet_name: None,
    }
}

/// リセット券の（残り・一番早い期限・取った時刻）。アプリが取った分と Claude Code のキャッシュの
/// うち、券が読めた新しい方を使う（使用率の新しい方に券が入っているとは限らない）。
/// 取った後に期限の過ぎた券は数えない。
fn newest_reset_credits(
    sources: [Option<(&SubscriptionQuota, i64)>; 2],
    now_ms: i64,
) -> Option<(usize, Option<String>, i64)> {
    let (credits, at) = sources
        .into_iter()
        .flatten()
        .filter_map(|(quota, at)| quota.reset_credits.as_ref().map(|credits| (credits, at)))
        .max_by_key(|(_, at)| *at)?;
    let left: Vec<_> = credits
        .expires_at
        .iter()
        .filter(|end| !end.as_deref().is_some_and(|end| is_past(end, now_ms)))
        .collect();
    Some((left.len(), left.first().and_then(|end| (*end).clone()), at))
}

fn is_past(at: &str, now_ms: i64) -> bool {
    chrono::DateTime::parse_from_rfc3339(at).is_ok_and(|at| at.timestamp_millis() <= now_ms)
}

/// 書き直すかどうかを決める時に比べる部分（取得時刻の揺れや 1% 未満の差では書き直さない）
fn significant(status: &PcStatus) -> Value {
    json!({
        "pc": status.pc,
        "current": status.current_account,
        "tailnet": status.tailnet_name,
        "accounts": status.accounts.iter().map(|a| json!([
            a.id,
            a.email,
            a.weekly_pct.map(f64::round),
            a.weekly_resets_at.as_deref().map(minute_of),
            a.session_pct.map(|p| (p / 5.0).round()),
            a.reset_credits,
            a.reset_credits_expires_at.as_deref().map(minute_of),
            a.requires_reauth,
        ])).collect::<Vec<_>>(),
    })
}

/// `2026-12-26T13:00:00.123+00:00` → `2026-12-26T13:00`（秒以下の揺れを無視）
fn minute_of(at: &str) -> String {
    at.chars().take(16).collect()
}

/// 新しく使用率が取れていないアカウントは、前に書き出した値を取得の時刻ごと引き継ぐ。
/// アプリを起動し直すと、起動中に取った値が消え、カードが取り直すまで空になるため。
/// 再開の時刻を過ぎた値は画面の側で 0% として扱う。
pub fn carry_over(previous: &PcStatus, next: &mut PcStatus) {
    let now_ms = next.updated_at;
    for account in &mut next.accounts {
        let Some(old) = previous
            .accounts
            .iter()
            .find(|old| old.id == account.id && old.queried_at.is_some())
        else {
            continue;
        };
        carry_over_reset_credits(old, account, now_ms);
        if account.queried_at.is_some() {
            continue;
        }
        account.weekly_pct = old.weekly_pct;
        account.weekly_resets_at = old.weekly_resets_at.clone();
        account.session_pct = old.session_pct;
        account.session_resets_at = old.session_resets_at.clone();
        account.queried_at = old.queried_at;
    }
}

/// リセット券だけの引き継ぎ。使用率は新しく取れても券が読めないことがあるため。
/// 券はほかの所で使われることがあるので、取ってから 1 日・一番早い期限のどちらかまで。
fn carry_over_reset_credits(old: &AccountUsage, account: &mut AccountUsage, now_ms: i64) {
    let Some(at) = old.reset_credits_at.or(old.queried_at) else {
        return;
    };
    let expired = old
        .reset_credits_expires_at
        .as_deref()
        .is_some_and(|end| is_past(end, now_ms));
    if account.reset_credits.is_some()
        || old.reset_credits.is_none()
        || expired
        || now_ms - at > RESET_CREDITS_KEEP_MS
    {
        return;
    }
    account.reset_credits = old.reset_credits;
    account.reset_credits_expires_at = old.reset_credits_expires_at.clone();
    account.reset_credits_at = Some(at);
}

pub fn needs_publish(previous: Option<&PcStatus>, next: &PcStatus) -> bool {
    match previous {
        None => true,
        Some(previous) => {
            significant(previous) != significant(next)
                || next.updated_at - previous.updated_at >= HEARTBEAT_MS
        }
    }
}

// ── gh ───────────────────────────────────────────────────────

/// GUI から起動したアプリは PATH が短いので、よくある置き場から探し、最後にログインシェルに聞く。
pub fn gh_path() -> Option<PathBuf> {
    for candidate in ["/opt/homebrew/bin/gh", "/usr/local/bin/gh", "/usr/bin/gh"] {
        if Path::new(candidate).is_file() {
            return Some(PathBuf::from(candidate));
        }
    }
    if let Some(home) = dirs::home_dir() {
        for rel in [".local/bin/gh", "bin/gh"] {
            let path = home.join(rel);
            if path.is_file() {
                return Some(path);
            }
        }
    }
    let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());
    let out = Command::new(shell)
        .args(["-lc", "command -v gh"])
        .stdin(Stdio::null())
        .stderr(Stdio::null())
        .output()
        .ok()?;
    let found = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (out.status.success() && !found.is_empty()).then(|| PathBuf::from(found))
}

struct CliOutput {
    ok: bool,
    stdout: Vec<u8>,
    stderr: String,
}

fn run_cli(tool: &Path, args: &[&str], stdin: Option<&[u8]>) -> Result<CliOutput, String> {
    let mut cmd = Command::new(tool);
    cmd.args(args)
        .env("GH_PROMPT_DISABLED", "1")
        .env("NO_COLOR", "1")
        .env("GH_NO_UPDATE_NOTIFIER", "1")
        .stdin(if stdin.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|error| format!("{} を起動できません: {error}", tool.display()))?;
    if let (Some(data), Some(mut input)) = (stdin, child.stdin.take()) {
        input
            .write_all(data)
            .map_err(|error| format!("gh へ書けません: {error}"))?;
        // drop で閉じる
    }
    let mut stdout = child.stdout.take().ok_or("gh の出力を読めません")?;
    let mut stderr = child.stderr.take().ok_or("gh の出力を読めません")?;
    let out_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.read_to_end(&mut buf);
        buf
    });
    let err_reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stderr.read_to_end(&mut buf);
        buf
    });
    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) if started.elapsed() < GH_TIMEOUT => {
                std::thread::sleep(Duration::from_millis(50))
            }
            Ok(None) => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(format!("{} が時間内に終わりませんでした", tool.display()));
            }
            Err(error) => return Err(error.to_string()),
        }
    };
    Ok(CliOutput {
        ok: status.success(),
        stdout: out_reader.join().unwrap_or_default(),
        stderr: String::from_utf8_lossy(&err_reader.join().unwrap_or_default())
            .trim()
            .to_string(),
    })
}

fn split_repo(repo: &str) -> Result<(&str, &str), String> {
    repo.split_once('/')
        .filter(|(owner, name)| !owner.is_empty() && !name.is_empty() && !name.contains('/'))
        .ok_or_else(|| format!("statusRepo は owner/name の形で書いてください: {repo}"))
}

/// (状況, file 名, blob の sha)
type RemotePc = (PcStatus, String, String);

/// 全 PC の JSON を 1 回の GraphQL で読む。
struct Remote {
    pcs: Vec<RemotePc>,
    labels: BTreeMap<String, String>,
}

fn fetch_all(gh: &Path, repo: &str) -> Result<Remote, String> {
    let (owner, name) = split_repo(repo)?;
    let query = "query($owner:String!,$name:String!,$expr:String!,$labels:String!){repository(owner:$owner,name:$name){pcs:object(expression:$expr){... on Tree{entries{name oid object{... on Blob{text}}}}} labels:object(expression:$labels){... on Blob{text}}}}";
    let expr = format!("HEAD:{STATUS_DIR}");
    let out = run_cli(
        gh,
        &[
            "api",
            "graphql",
            "-f",
            &format!("query={query}"),
            "-f",
            &format!("owner={owner}"),
            "-f",
            &format!("name={name}"),
            "-f",
            &format!("expr={expr}"),
            "-f",
            &format!("labels=HEAD:{LABELS_FILE}"),
        ],
        None,
    )?;
    if !out.ok {
        return Err(gh_error("読み込み", &out.stderr));
    }
    let body: Value = serde_json::from_slice(&out.stdout)
        .map_err(|error| format!("gh の返りを読めません: {error}"))?;
    if body.pointer("/data/repository").is_some_and(Value::is_null) {
        return Err(format!("{repo} が見つからないか、読む権限がありません"));
    }
    let entries = body
        .pointer("/data/repository/pcs/entries")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default(); // pcs/ がまだ無い
    let mut list = Vec::new();
    for entry in entries {
        let Some(file) = entry.get("name").and_then(Value::as_str) else {
            continue;
        };
        if !file.ends_with(".json") {
            continue;
        }
        let sha = entry.get("oid").and_then(Value::as_str).unwrap_or_default();
        let Some(text) = entry.pointer("/object/text").and_then(Value::as_str) else {
            continue;
        };
        match serde_json::from_str::<PcStatus>(text) {
            Ok(status) => list.push((status, file.to_string(), sha.to_string())),
            Err(error) => log::warn!("[PcStatus] {file} を読めません: {error}"),
        }
    }
    let labels = body
        .pointer("/data/repository/labels/text")
        .and_then(Value::as_str)
        .map(parse_labels)
        .unwrap_or_default();
    Ok(Remote { pcs: list, labels })
}

// ── PC のラベル ───────────────────────────────────────────────

const LABELS_FILE: &str = "labels.json";
const LABEL_MAX_CHARS: usize = 40;

fn parse_labels(text: &str) -> BTreeMap<String, String> {
    serde_json::from_str::<BTreeMap<String, String>>(text)
        .map(|map| {
            map.into_iter()
                .filter_map(|(pc, label)| Some((pc, clean_label(&label).ok()??)))
                .collect()
        })
        .unwrap_or_else(|error| {
            log::warn!("[PcStatus] {LABELS_FILE} を読めません: {error}");
            BTreeMap::new()
        })
}

/// 前後の空白を除き、改行等の制御文字を拒む。空なら None（ラベルを外す）
pub fn clean_label(label: &str) -> Result<Option<String>, String> {
    let label = label.trim();
    if label.chars().any(char::is_control) {
        return Err("ラベルに改行やタブは使えません".to_string());
    }
    if label.chars().count() > LABEL_MAX_CHARS {
        return Err(format!("ラベルは {LABEL_MAX_CHARS} 文字までです"));
    }
    Ok((!label.is_empty()).then(|| label.to_string()))
}

/// ラベルを付ける・直す・外す（空なら外す）
pub fn apply_label(
    labels: &mut BTreeMap<String, String>,
    pc: &str,
    label: &str,
) -> Result<(), String> {
    let pc = pc.trim();
    if pc.is_empty() || pc.chars().count() > 64 || pc.chars().any(char::is_control) {
        return Err("PC の名前が正しくありません".to_string());
    }
    match clean_label(label)? {
        Some(label) => labels.insert(pc.to_string(), label),
        None => labels.remove(pc),
    };
    Ok(())
}

/// 共有 repo の labels.json を今の中身と sha で読む（まだ無ければ空と None）
fn read_labels(
    gh: &Path,
    repo: &str,
) -> Result<(BTreeMap<String, String>, Option<String>), String> {
    let out = run_cli(
        gh,
        &["api", &format!("repos/{repo}/contents/{LABELS_FILE}")],
        None,
    )?;
    if !out.ok {
        if out.stderr.contains("404") || out.stderr.contains("Not Found") {
            return Ok((BTreeMap::new(), None));
        }
        return Err(gh_error("ラベルの読み込み", &out.stderr));
    }
    let body: Value = serde_json::from_slice(&out.stdout)
        .map_err(|error| format!("gh の返りを読めません: {error}"))?;
    let sha = body.get("sha").and_then(Value::as_str).map(str::to_string);
    let encoded: String = body
        .get("content")
        .and_then(Value::as_str)
        .unwrap_or_default()
        .split_whitespace()
        .collect();
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(encoded)
        .map_err(|error| format!("{LABELS_FILE} を読めません: {error}"))?;
    Ok((parse_labels(&String::from_utf8_lossy(&bytes)), sha))
}

/// PC にラベルを付けて共有 repo へ書く。ほかの PC と同時に書いた時は読み直して 1 回だけやり直す
pub fn set_label(
    config: &LocalConfig,
    pc: &str,
    label: &str,
) -> Result<BTreeMap<String, String>, String> {
    // 書く前に形を確かめる（gh を呼ぶ前に誤りを返す）
    apply_label(&mut BTreeMap::new(), pc, label)?;
    let repo = status_repo(config);
    let gh = gh_path().ok_or_else(|| {
        "gh が見つかりません。brew install gh と gh auth login を行ってください".to_string()
    })?;
    let mut last_error = String::new();
    for _ in 0..2 {
        let (mut labels, sha) = read_labels(&gh, &repo)?;
        apply_label(&mut labels, pc, label)?;
        let content = serde_json::to_vec_pretty(&labels).map_err(|error| error.to_string())?;
        let out = put_file(
            &gh,
            &repo,
            LABELS_FILE,
            &content,
            &format!("label: {}", pc.trim()),
            sha,
        )?;
        if out.ok {
            return Ok(labels);
        }
        last_error = out.stderr;
    }
    Err(gh_error("ラベルの書き込み", &last_error))
}

fn put_file(
    gh: &Path,
    repo: &str,
    path: &str,
    content: &[u8],
    message: &str,
    sha: Option<String>,
) -> Result<CliOutput, String> {
    let mut body = json!({
        "message": message,
        "content": base64::engine::general_purpose::STANDARD.encode(content),
    });
    if let Some(sha) = sha {
        body["sha"] = Value::String(sha);
    }
    let body = serde_json::to_vec(&body).map_err(|error| error.to_string())?;
    run_cli(
        gh,
        &[
            "api",
            "-X",
            "PUT",
            &format!("repos/{repo}/contents/{path}"),
            "--input",
            "-",
            "--silent",
        ],
        Some(&body),
    )
}

fn current_sha(gh: &Path, repo: &str, file: &str) -> Option<String> {
    let out = run_cli(
        gh,
        &[
            "api",
            &format!("repos/{repo}/contents/{STATUS_DIR}/{file}"),
            "--jq",
            ".sha",
        ],
        None,
    )
    .ok()?;
    let sha = String::from_utf8_lossy(&out.stdout).trim().to_string();
    (out.ok && !sha.is_empty()).then_some(sha)
}

fn publish(
    gh: &Path,
    repo: &str,
    file: &str,
    status: &PcStatus,
    sha: Option<String>,
) -> Result<(), String> {
    let content = serde_json::to_vec_pretty(status).map_err(|error| error.to_string())?;
    let mut sha = sha;
    for attempt in 0..2 {
        let out = put_file(
            gh,
            repo,
            &format!("{STATUS_DIR}/{file}"),
            &content,
            &format!("status: {}", status.pc),
            sha.clone(),
        )?;
        if out.ok {
            return Ok(());
        }
        // 別の PC が同時に書いて枝の先が動いた・sha が古い: 今の sha を取り直して 1 回だけやり直す
        if attempt == 0 {
            sha = current_sha(gh, repo, file);
            continue;
        }
        return Err(gh_error("書き出し", &out.stderr));
    }
    Ok(())
}

// ── 古い状況を消す ─────────────────────────────────────────────

/// `pcs/<file>` を 1 つ消す。読んだ時の sha を渡すので、その後に書き直されていれば GitHub が断る
fn delete_file(
    gh: &Path,
    repo: &str,
    file: &str,
    sha: &str,
    message: &str,
) -> Result<CliOutput, String> {
    let body = serde_json::to_vec(&json!({"message": message, "sha": sha}))
        .map_err(|error| error.to_string())?;
    run_cli(
        gh,
        &[
            "api",
            "-X",
            "DELETE",
            &format!("repos/{repo}/contents/{STATUS_DIR}/{file}"),
            "--input",
            "-",
            "--silent",
        ],
        Some(&body),
    )
}

/// 名前を替える前にこの PC が書いた file か。次を全部満たす時だけ true:
/// Tailscale の名前がこの PC と同じ・file 名が違う・この PC の今の状況より古い・書き出しが止まっている
fn is_superseded(old: &PcStatus, old_file: &str, mine: &PcStatus, my_file: &str) -> bool {
    let name = |status: &PcStatus| {
        status
            .tailnet_name
            .as_deref()
            .map(|name| name.trim().to_ascii_lowercase())
            .filter(|name| !name.is_empty())
    };
    name(mine).is_some()
        && name(mine) == name(old)
        && old_file != my_file
        && old.updated_at < mine.updated_at
        && mine.updated_at - old.updated_at > STALE_MS
}

/// PC の名前を替えると新しい file に書き始め、前の名前の file が残って同じ PC が 2 行になる。
/// 自分の前の file だけを消し、消せた分を一覧からも除く。消せなければ次に書き出した時にまた試す
fn remove_superseded(
    gh: &Path,
    repo: &str,
    mine: &PcStatus,
    my_file: &str,
    pcs: &mut Vec<RemotePc>,
) {
    pcs.retain(|(old, file, sha)| {
        if !is_superseded(old, file, mine, my_file) {
            return true;
        }
        let message = format!("remove: {}（{} に名前を替えた）", old.pc, mine.pc);
        match delete_file(gh, repo, file, sha, &message) {
            Ok(out) if out.ok => {
                log::info!("[PcStatus] 名前を替える前の状況を消しました: {STATUS_DIR}/{file}");
                false
            }
            Ok(out) => {
                log::warn!(
                    "[PcStatus] {STATUS_DIR}/{file} を消せません: {}",
                    out.stderr
                );
                true
            }
            Err(error) => {
                log::warn!("[PcStatus] {STATUS_DIR}/{file} を消せません: {error}");
                true
            }
        }
    });
}

/// 一覧から外す file を選ぶ。None はもう無い（ほかの PC が先に外した）。
/// `updated_at` は画面で見ていた最終更新。それから書き直されていれば断る
fn pick_removal<'a>(
    pcs: &'a [RemotePc],
    pc: &str,
    updated_at: i64,
    my_file: &str,
    now_ms: i64,
) -> Result<Option<&'a RemotePc>, String> {
    let Some(found) = pcs.iter().find(|(status, _, _)| status.pc == pc) else {
        return Ok(None);
    };
    let (status, file, _) = found;
    if file == my_file {
        return Err("この PC は一覧から外せません".to_string());
    }
    if status.updated_at != updated_at || now_ms - status.updated_at <= STALE_MS {
        return Err(format!(
            "{pc} の状況が新しくなっていたので、外しませんでした"
        ));
    }
    Ok(Some(found))
}

fn remove_with(
    gh: &Path,
    repo: &str,
    my_file: &str,
    pc: &str,
    updated_at: i64,
    now_ms: i64,
) -> Result<(), String> {
    let mut last_error = String::new();
    for _ in 0..2 {
        let remote = fetch_all(gh, repo)?;
        let Some((_, file, sha)) = pick_removal(&remote.pcs, pc, updated_at, my_file, now_ms)?
        else {
            return Ok(());
        };
        let out = delete_file(gh, repo, file, sha, &format!("remove: {pc}"))?;
        if out.ok {
            log::info!("[PcStatus] 一覧から外しました: {STATUS_DIR}/{file}");
            return Ok(());
        }
        // ほかの PC が同時に書いた等: 読み直し、外してよいかも確かめ直して 1 回だけやり直す
        last_error = out.stderr;
    }
    Err(gh_error("一覧から外す操作", &last_error))
}

/// 長く更新の無い PC を一覧から外す（共有 repo のその PC の file を消す）。
/// その PC のアプリがまた動けば、書き直されて一覧に戻る
pub fn remove_pc(
    config: &LocalConfig,
    pc: &str,
    updated_at: i64,
    now_ms: i64,
) -> Result<(), String> {
    let gh = gh_path().ok_or_else(|| {
        "gh が見つかりません。brew install gh と gh auth login を行ってください".to_string()
    })?;
    let my_file = file_name_for(&pc_name(config));
    remove_with(&gh, &status_repo(config), &my_file, pc, updated_at, now_ms)
}

fn gh_error(what: &str, stderr: &str) -> String {
    let first = stderr.lines().next().unwrap_or("").trim();
    if stderr.contains("auth login") || stderr.contains("not logged") {
        format!("gh がログインしていません（{what}）: `gh auth login` を実行してください")
    } else if first.is_empty() {
        format!("gh の{what}に失敗しました")
    } else {
        format!("gh の{what}に失敗しました: {first}")
    }
}

/// この PC の Claude Code が今ログインしているアカウントが、アプリに登録されていない時の分。
/// `~/.claude.json` の `oauthAccount`（メール・プラン）と `cachedUsageUtilization` から作る。
/// トークンは読まない（`.claude.json` にトークンは無い）。
pub fn current_login_account(global_config: &Path, id: &str) -> Option<LocalAccount> {
    let doc: Value = serde_json::from_slice(&std::fs::read(global_config).ok()?).ok()?;
    let oauth = doc.get("oauthAccount")?;
    let account_uuid = id.split_once(':').map_or(id, |(uuid, _)| uuid);
    if oauth.get("accountUuid").and_then(Value::as_str) != Some(account_uuid) {
        return None;
    }
    let text = |key: &str| {
        oauth
            .get(key)
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .map(str::to_string)
    };
    let cached_usage = doc
        .get("cachedUsageUtilization")
        .filter(|cached| cached.get("accountUuid").and_then(Value::as_str) == Some(account_uuid))
        .and_then(|cached| {
            let at = cached.get("fetchedAtMs")?;
            let at = at.as_i64().or_else(|| at.as_f64().map(|v| v as i64))?;
            let utilization = cached.get("utilization").filter(|v| v.is_object())?.clone();
            Some((utilization, at))
        });
    Some(LocalAccount {
        id: id.to_string(),
        email: text("emailAddress"),
        plan: text("planDisplayName"),
        requires_reauth: false,
        live_quota: None,
        cached_usage,
    })
}

// ── Tailscale ───────────────────────────────────────────────

pub fn tailscale_path() -> Option<PathBuf> {
    [
        "/usr/local/bin/tailscale",
        "/opt/homebrew/bin/tailscale",
        "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
        "/usr/bin/tailscale",
    ]
    .into_iter()
    .map(PathBuf::from)
    .find(|path| path.is_file())
}

/// `tailscale status --json` → 自分と相手の一覧。DNS 名の先頭を名前にする
pub fn parse_tailscale_status(body: &Value) -> Vec<TailnetPc> {
    fn one(node: &Value, is_self: bool) -> Option<TailnetPc> {
        let dns = node.get("DNSName").and_then(Value::as_str).unwrap_or("");
        let host = node.get("HostName").and_then(Value::as_str).unwrap_or("");
        let name = dns.split('.').next().filter(|label| !label.is_empty())?;
        let last_seen = node
            .get("LastSeen")
            .and_then(Value::as_str)
            .filter(|at| !at.starts_with("0001-"))
            .map(str::to_string);
        Some(TailnetPc {
            name: name.to_ascii_lowercase(),
            display_name: if host.is_empty() {
                name.to_string()
            } else {
                host.to_string()
            },
            os: node
                .get("OS")
                .and_then(Value::as_str)
                .filter(|os| !os.is_empty())
                .map(str::to_string),
            online: is_self || node.get("Online").and_then(Value::as_bool).unwrap_or(false),
            is_self,
            last_seen,
        })
    }
    let mut list: Vec<TailnetPc> = Vec::new();
    if let Some(me) = body.get("Self").and_then(|node| one(node, true)) {
        list.push(me);
    }
    if let Some(peers) = body.get("Peer").and_then(Value::as_object) {
        list.extend(peers.values().filter_map(|node| one(node, false)));
    }
    list.sort_by(|a, b| b.is_self.cmp(&a.is_self).then_with(|| a.name.cmp(&b.name)));
    list
}

/// この PC の Tailscale から PC の一覧を読む（ほかの PC へは何も送らない）。使えなければ空
pub fn tailnet_pcs() -> Vec<TailnetPc> {
    let Some(tailscale) = tailscale_path() else {
        return Vec::new();
    };
    match run_cli(&tailscale, &["status", "--json"], None) {
        Ok(out) if out.ok => serde_json::from_slice::<Value>(&out.stdout)
            .map(|body| parse_tailscale_status(&body))
            .unwrap_or_default(),
        Ok(out) => {
            log::info!("[PcStatus] tailscale status が失敗: {}", out.stderr);
            Vec::new()
        }
        Err(error) => {
            log::info!("[PcStatus] tailscale を読めません: {error}");
            Vec::new()
        }
    }
}

/// 読んで、要れば自分の分を書き、全 PC 分を返す。ブロックする（spawn_blocking から呼ぶ）。
pub fn sync(config: &LocalConfig, mut mine: PcStatus, tailnet: Vec<TailnetPc>) -> PcStatusBoard {
    let repo = status_repo(config);
    let this_pc = mine.pc.clone();
    let file = file_name_for(&this_pc);
    let mut board = PcStatusBoard {
        this_pc: this_pc.clone(),
        repo: repo.clone(),
        pcs: Vec::new(),
        published: false,
        error: None,
        tailnet,
        labels: BTreeMap::new(),
    };
    let Some(gh) = gh_path() else {
        board.pcs = vec![mine];
        board.error = Some(
            "gh が見つかりません。brew install gh と gh auth login を行ってください".to_string(),
        );
        return board;
    };
    let mut remote = match fetch_all(&gh, &repo) {
        Ok(remote) => remote,
        Err(error) => {
            board.pcs = vec![mine];
            board.error = Some(error);
            return board;
        }
    };
    board.labels = remote.labels;
    let previous = remote.pcs.iter().find(|(_, name, _)| *name == file);
    if let Some((old, _, _)) = previous {
        carry_over(old, &mut mine);
    }
    if config.publish != Some(false) && needs_publish(previous.map(|(status, _, _)| status), &mine)
    {
        match publish(
            &gh,
            &repo,
            &file,
            &mine,
            previous.map(|(_, _, sha)| sha.clone()),
        ) {
            Ok(()) => board.published = true,
            Err(e) => board.error = Some(e),
        }
    }
    // 今の名前で書けた時だけ、前の名前の分を片付ける（書けないまま消すと一覧から居なくなる）
    if board.published {
        remove_superseded(&gh, &repo, &mine, &file, &mut remote.pcs);
    }
    let mut pcs: Vec<PcStatus> = remote
        .pcs
        .into_iter()
        .filter(|(_, name, _)| *name != file)
        .map(|(status, _, _)| status)
        .collect();
    pcs.push(mine);
    pcs.sort_by(|a, b| a.pc.cmp(&b.pc));
    board.pcs = pcs;
    board
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(
        id: &str,
        live: Option<SubscriptionQuota>,
        cached: Option<(Value, i64)>,
    ) -> LocalAccount {
        LocalAccount {
            id: id.to_string(),
            email: Some(format!("{id}@example.com")),
            plan: Some("max".to_string()),
            requires_reauth: false,
            live_quota: live,
            cached_usage: cached,
        }
    }

    fn usage_body(weekly: f64, resets: &str) -> Value {
        json!({
            "five_hour": {"utilization": 10.0, "resets_at": null},
            "seven_day": {"utilization": weekly, "resets_at": resets},
        })
    }

    #[test]
    fn file_names_are_safe_and_distinct() {
        assert_eq!(file_name_for("mac-studio"), "mac-studio.json");
        assert_eq!(file_name_for("Tm の MacBook Pro"), "tm-macbook-pro.json");
        let a = file_name_for("会議室");
        let b = file_name_for("経理");
        assert!(a.starts_with("pc-") && a.ends_with(".json"));
        assert_ne!(a, b);
        assert!(!file_name_for("../etc").contains('/'));
    }

    #[test]
    fn collect_uses_cache_when_app_has_not_queried() {
        let status = collect(
            "pc1",
            Some("a".to_string()),
            vec![account(
                "a",
                None,
                Some((usage_body(39.0, "2026-12-26T13:00:00+00:00"), 5)),
            )],
            100,
        );
        let a = &status.accounts[0];
        assert_eq!(a.weekly_pct, Some(39.0));
        assert_eq!(
            a.weekly_resets_at.as_deref(),
            Some("2026-12-26T13:00:00+00:00")
        );
        assert_eq!(a.session_pct, Some(10.0));
        assert_eq!(a.queried_at, Some(5));
        assert_eq!(a.reset_credits, None);
        assert_eq!(status.current_account.as_deref(), Some("a"));
    }

    #[test]
    fn collect_prefers_the_newer_of_live_and_cache() {
        let mut live = crate::services::subscription::parse_claude_quota(&usage_body(
            80.0,
            "2026-12-26T13:00:00+00:00",
        ));
        live.queried_at = Some(50);
        let newer_cache = Some((usage_body(90.0, "2026-12-26T13:00:00+00:00"), 60));
        let older_cache = Some((usage_body(70.0, "2026-12-26T13:00:00+00:00"), 40));
        let pick = |cache| {
            collect("pc", None, vec![account("a", Some(live.clone()), cache)], 0).accounts[0]
                .weekly_pct
        };
        assert_eq!(pick(newer_cache), Some(90.0));
        assert_eq!(pick(older_cache), Some(80.0));
    }

    #[test]
    fn publish_only_on_meaningful_change_or_heartbeat() {
        let base = collect(
            "pc",
            Some("a".to_string()),
            vec![account(
                "a",
                None,
                Some((usage_body(39.2, "2026-12-26T13:00:00.100+00:00"), 1)),
            )],
            1_000,
        );
        assert!(needs_publish(None, &base));
        let mut same = base.clone();
        same.updated_at += 60_000;
        same.accounts[0].queried_at = Some(999);
        same.accounts[0].weekly_pct = Some(39.4);
        same.accounts[0].weekly_resets_at = Some("2026-12-26T13:00:00.900+00:00".to_string());
        assert!(!needs_publish(Some(&base), &same));
        let mut switched = same.clone();
        switched.current_account = Some("b".to_string());
        assert!(needs_publish(Some(&base), &switched));
        let mut stale = same.clone();
        stale.updated_at = base.updated_at + HEARTBEAT_MS;
        assert!(needs_publish(Some(&base), &stale));
    }

    #[test]
    fn no_secret_fields_in_the_published_json() {
        let status = collect(
            "pc",
            None,
            vec![account(
                "a",
                None,
                Some((usage_body(1.0, "2026-12-26T13:00:00+00:00"), 1)),
            )],
            1,
        );
        let text = serde_json::to_string(&status).unwrap().to_lowercase();
        for word in ["token", "secret", "credential", "password", "/users/"] {
            assert!(!text.contains(word), "{word} が出力に含まれている");
        }
    }

    /// 券つきの控え（Claude Code が `.claude.json` に残す形。値は作り物）
    fn with_resets(mut body: Value, grants: Value) -> Value {
        body["cedar_ember"] =
            json!({"eligible": true, "ineligible_reason": null, "grants": grants});
        body
    }

    const END: &str = "2099-01-31T00:00:00+00:00";

    #[test]
    fn reset_credits_are_read_when_the_api_has_them() {
        let read = |body: Value| {
            let status = collect("pc", None, vec![account("a", None, Some((body, 7)))], 8);
            let a = status.accounts[0].clone();
            (
                a.reset_credits,
                a.reset_credits_expires_at,
                a.reset_credits_at,
            )
        };
        let base = || usage_body(100.0, "2026-12-26T13:00:00+00:00");
        assert_eq!(
            read(with_resets(
                base(),
                json!([{"resets_left": 2, "ends_at": END}])
            )),
            (Some(2), Some(END.to_string()), Some(7))
        );
        assert_eq!(
            read(with_resets(
                base(),
                json!([{"resets_left": 0, "ends_at": END}])
            )),
            (Some(0), None, Some(7))
        );
        assert_eq!(read(base()), (None, None, None));
    }

    #[test]
    fn reset_credits_survive_a_newer_usage_without_them() {
        let body = || usage_body(80.0, "2026-12-26T13:00:00+00:00");
        let mut live = crate::services::subscription::parse_claude_quota(&with_resets(
            body(),
            json!([{"resets_left": 1, "ends_at": END}]),
        ));
        live.queried_at = Some(50);
        // `claude -p /usage` のキャッシュの方が新しいが、券は入っていない
        let accounts = || vec![account("a", Some(live.clone()), Some((body(), 60)))];
        let a = collect("pc", None, accounts(), 100).accounts[0].clone();
        assert_eq!(
            (a.queried_at, a.reset_credits, a.reset_credits_at),
            (Some(60), Some(1), Some(50))
        );
        // 取った後に期限が過ぎた券は数えない
        let after = chrono::DateTime::parse_from_rfc3339(END)
            .unwrap()
            .timestamp_millis();
        let a = collect("pc", None, accounts(), after).accounts[0].clone();
        assert_eq!(
            (a.reset_credits, a.reset_credits_expires_at),
            (Some(0), None)
        );
    }

    #[test]
    fn reset_credits_are_carried_for_a_day_and_until_they_expire() {
        let body = || usage_body(80.0, "2026-12-26T13:00:00+00:00");
        let got = with_resets(body(), json!([{"resets_left": 1, "ends_at": END}]));
        let old = collect("pc", None, vec![account("a", None, Some((got, 10)))], 10);
        let carried = |old: &PcStatus, now: i64| {
            let mut next = collect(
                "pc",
                None,
                vec![account("a", None, Some((body(), now)))],
                now,
            );
            carry_over(old, &mut next);
            let a = next.accounts[0].clone();
            assert_eq!(a.queried_at, Some(now));
            (a.reset_credits, a.reset_credits_at)
        };
        assert_eq!(carried(&old, 1_000), (Some(1), Some(10)));
        assert_eq!(carried(&old, 11 + RESET_CREDITS_KEEP_MS), (None, None));
        let mut expired = old.clone();
        expired.accounts[0].reset_credits_expires_at = Some("1970-01-01T00:00:00+00:00".into());
        assert_eq!(carried(&expired, 1_000), (None, None));
    }

    #[test]
    fn reset_credits_of_another_account_or_past_expiry_are_not_shown() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(".claude.json");
        let read = |cache_owner: &str, ends_at: &str| {
            let utilization = with_resets(
                usage_body(40.0, "2099-01-01T00:00:00+00:00"),
                json!([{"resets_left": 1, "ends_at": ends_at}]),
            );
            std::fs::write(
                &path,
                serde_json::to_vec(&json!({
                    "oauthAccount": {"accountUuid": "u1", "emailAddress": "me@example.com"},
                    "cachedUsageUtilization": {
                        "accountUuid": cache_owner, "fetchedAtMs": 1000, "utilization": utilization,
                    },
                }))
                .unwrap(),
            )
            .unwrap();
            let read_cached = crate::services::claude_account::usage::read_cached(&path, "u1")
                .map(|cached| (cached.utilization, cached.fetched_at_ms));
            // アプリに登録したアカウントと、登録していない今のログインの両方の道
            let registered = account("u1:o1", None, read_cached);
            let login = current_login_account(&path, "u1:o1").unwrap();
            [registered, login]
                .map(|local| collect("pc", None, vec![local], 2000).accounts[0].reset_credits)
        };
        assert_eq!(read("u1", END), [Some(1), Some(1)]);
        // 控えが別のアカウントの物なら、枚数を出さない
        assert_eq!(read("u2", END), [None, None]);
        // 期限の過ぎた券は、今使える枚数に数えない
        assert_eq!(read("u1", "2020-01-01T00:00:00+00:00"), [Some(0), Some(0)]);
    }

    #[test]
    fn published_reset_credits_have_only_count_expiry_and_time() {
        let body = with_resets(
            usage_body(40.0, "2099-01-01T00:00:00+00:00"),
            json!([{"id": "grant-id", "label": "grant label", "resets_left": 1, "ends_at": END}]),
        );
        let status = collect("pc", None, vec![account("a", None, Some((body, 7)))], 8);
        let published = serde_json::to_value(&status).unwrap();
        let usage = published["accounts"][0].as_object().unwrap();
        let mut keys: Vec<_> = usage.keys().filter(|key| key.contains("reset")).collect();
        keys.sort();
        assert_eq!(
            keys,
            ["resetCredits", "resetCreditsAt", "resetCreditsExpiresAt"]
        );
        assert_eq!(usage["resetCredits"], 1);
        assert_eq!(usage["resetCreditsExpiresAt"], END);
        assert_eq!(usage["resetCreditsAt"], 7);
        let text = published.to_string();
        assert!(!text.contains("grant") && !text.contains("cedar_ember"));
    }

    #[test]
    fn older_status_files_without_reset_expiry_still_parse() {
        let text = r#"{"id":"a","email":null,"plan":null,"weeklyPct":null,"weeklyResetsAt":null,"sessionPct":null,"sessionResetsAt":null,"resetCredits":null,"requiresReauth":false,"queriedAt":null}"#;
        let usage: AccountUsage = serde_json::from_str(text).unwrap();
        assert_eq!(usage.reset_credits_expires_at, None);
        // 取れていない時は新しい項目を書かない（前の版と同じ形）
        assert!(!serde_json::to_string(&usage)
            .unwrap()
            .contains("resetCreditsExpiresAt"));
    }

    #[test]
    fn tailscale_status_lists_self_first_with_online_flags() {
        let body = json!({
            "Self": {"HostName": "Mac Studio", "DNSName": "mac-studio.tail0000.ts.net.", "OS": "macOS", "Online": true},
            "Peer": {
                "k1": {"HostName": "MacBook Pro (3)", "DNSName": "macbook-sub-note1.tail0000.ts.net.", "OS": "macOS", "Online": false, "LastSeen": "2026-12-20T10:00:00Z"},
                "k2": {"HostName": "MacBook Air", "DNSName": "MacBook-Sub-Note4.tail0000.ts.net.", "OS": "macOS", "Online": true, "LastSeen": "0001-01-01T00:00:00Z"},
                "k3": {"HostName": "no-dns", "DNSName": "", "Online": true},
            },
        });
        let list = parse_tailscale_status(&body);
        assert_eq!(
            list.iter()
                .map(|pc| (pc.name.as_str(), pc.online, pc.is_self))
                .collect::<Vec<_>>(),
            vec![
                ("mac-studio", true, true),
                ("macbook-sub-note1", false, false),
                ("macbook-sub-note4", true, false),
            ]
        );
        assert_eq!(list[1].display_name, "MacBook Pro (3)");
        assert_eq!(list[1].last_seen.as_deref(), Some("2026-12-20T10:00:00Z"));
        assert_eq!(list[2].last_seen, None);
    }

    #[test]
    fn older_status_files_without_tailnet_name_still_parse() {
        let text = r#"{"pc":"old","updatedAt":1,"appVersion":"4.0.59","currentAccount":null,"accounts":[]}"#;
        let status: PcStatus = serde_json::from_str(text).unwrap();
        assert_eq!(status.tailnet_name, None);
    }

    #[test]
    fn labels_are_set_changed_and_removed() {
        let mut labels = BTreeMap::new();
        apply_label(&mut labels, "mac-studio", "  本社の Mac Studio ").unwrap();
        assert_eq!(
            labels.get("mac-studio").map(String::as_str),
            Some("本社の Mac Studio")
        );
        apply_label(&mut labels, "mac-studio", "メイン").unwrap();
        assert_eq!(labels.get("mac-studio").map(String::as_str), Some("メイン"));
        apply_label(&mut labels, "mac-studio", "   ").unwrap();
        assert!(labels.is_empty());
    }

    #[test]
    fn bad_labels_are_refused() {
        let mut labels = BTreeMap::new();
        assert!(apply_label(&mut labels, "pc", "1行目\n2行目").is_err());
        assert!(apply_label(&mut labels, "pc", &"あ".repeat(41)).is_err());
        assert!(apply_label(&mut labels, "pc", &"あ".repeat(40)).is_ok());
        assert!(apply_label(&mut labels, " ", "名前").is_err());
    }

    #[test]
    fn broken_or_bad_label_entries_are_skipped_on_read() {
        assert!(parse_labels("not json").is_empty());
        let labels = parse_labels(r#"{"a":"メイン","b":"  ","c":"x\ny"}"#);
        assert_eq!(labels.len(), 1);
        assert_eq!(labels.get("a").map(String::as_str), Some("メイン"));
    }

    #[test]
    fn current_login_is_read_from_claude_json_when_not_registered() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(".claude.json");
        std::fs::write(
            &path,
            serde_json::to_vec(&json!({
                "oauthAccount": {"accountUuid": "u1", "emailAddress": "me@example.com", "planDisplayName": "Ultra"},
                "cachedUsageUtilization": {"accountUuid": "u1", "fetchedAtMs": 1000, "utilization": {"seven_day": {"utilization": 42.0, "resets_at": "2026-12-26T13:00:00+00:00"}}},
            }))
            .unwrap(),
        )
        .unwrap();
        let account = current_login_account(&path, "u1:org1").unwrap();
        assert_eq!(account.email.as_deref(), Some("me@example.com"));
        assert_eq!(account.plan.as_deref(), Some("Ultra"));
        assert_eq!(account.cached_usage.as_ref().map(|(_, at)| *at), Some(1000));
        // 別のアカウントの id なら作らない
        assert!(current_login_account(&path, "u2:org1").is_none());
    }

    #[test]
    fn missing_usage_is_carried_over_from_the_previous_publish() {
        let mut old = collect("pc", None, vec![], 1);
        old.accounts = vec![
            AccountUsage {
                id: "a".into(),
                email: Some("a@example.com".into()),
                plan: None,
                weekly_pct: Some(39.0),
                weekly_resets_at: Some("2026-12-26T13:00:00+00:00".into()),
                session_pct: Some(5.0),
                session_resets_at: None,
                reset_credits: Some(2),
                reset_credits_expires_at: None,
                reset_credits_at: None,
                requires_reauth: false,
                queried_at: Some(100),
            },
            AccountUsage {
                id: "b".into(),
                email: None,
                plan: None,
                weekly_pct: Some(10.0),
                weekly_resets_at: None,
                session_pct: None,
                session_resets_at: None,
                reset_credits: None,
                reset_credits_expires_at: None,
                reset_credits_at: None,
                requires_reauth: false,
                queried_at: Some(100),
            },
        ];
        let mut next = old.clone();
        // a は今回取れていない（起動し直した）、b は新しく取れた
        for account in &mut next.accounts {
            if account.id == "a" {
                account.weekly_pct = None;
                account.weekly_resets_at = None;
                account.session_pct = None;
                account.reset_credits = None;
                account.queried_at = None;
            } else {
                account.weekly_pct = Some(20.0);
                account.queried_at = Some(200);
            }
        }
        carry_over(&old, &mut next);
        let a = next.accounts.iter().find(|x| x.id == "a").unwrap();
        assert_eq!(
            (a.weekly_pct, a.queried_at, a.reset_credits),
            (Some(39.0), Some(100), Some(2))
        );
        let b = next.accounts.iter().find(|x| x.id == "b").unwrap();
        assert_eq!((b.weekly_pct, b.queried_at), (Some(20.0), Some(200)));
    }

    const HOUR: i64 = 60 * 60 * 1000;

    fn remote_pc(pc: &str, tailnet: Option<&str>, updated_at: i64) -> RemotePc {
        let mut status = collect(pc, None, vec![], updated_at);
        status.tailnet_name = tailnet.map(str::to_string);
        (status, file_name_for(pc), format!("sha-{pc}"))
    }

    #[test]
    fn only_my_own_stale_file_under_an_older_name_is_superseded() {
        let now = 100 * HOUR;
        let (mine, my_file, _) = remote_pc("note2", Some("ts-2"), now);
        let check = |(old, file, _): RemotePc| is_superseded(&old, &file, &mine, &my_file);
        assert!(check(remote_pc("Laptop", Some("ts-2"), now - 2 * HOUR)));
        assert!(check(remote_pc("Laptop", Some("TS-2"), now - 2 * HOUR)));
        // 別の PC・Tailscale の名前が分からない・自分の今の file・まだ動いている・自分より新しい
        assert!(!check(remote_pc("Laptop", Some("ts-3"), now - 2 * HOUR)));
        assert!(!check(remote_pc("Laptop", None, now - 2 * HOUR)));
        assert!(!check(remote_pc("note2", Some("ts-2"), now - 2 * HOUR)));
        assert!(!check(remote_pc("Laptop", Some("ts-2"), now - STALE_MS)));
        assert!(!check(remote_pc("Laptop", Some("ts-2"), now + HOUR)));
        // この PC の Tailscale の名前が分からなければ、同じく分からない file も消さない
        for name in [None, Some(" ")] {
            let (unnamed, file, _) = remote_pc("note2", name, now);
            let (old, old_file, _) = remote_pc("Laptop", name, now - 2 * HOUR);
            assert!(!is_superseded(&old, &old_file, &unnamed, &file));
        }
    }

    #[test]
    fn removal_is_refused_for_this_pc_and_for_updated_ones() {
        let now = 100 * HOUR;
        let old = now - 5 * HOUR;
        let pcs = vec![
            remote_pc("me", None, old),
            remote_pc("gone", None, old),
            remote_pc("alive", None, now - HOUR),
        ];
        let pick = |pc: &str, at: i64| {
            pick_removal(&pcs, pc, at, "me.json", now)
                .map(|found| found.map(|(_, file, _)| file.clone()))
        };
        assert_eq!(pick("gone", old), Ok(Some("gone.json".to_string())));
        assert_eq!(pick("nobody", old), Ok(None));
        assert!(pick("me", old).is_err());
        assert!(pick("gone", old - 1).is_err());
        assert!(pick("alive", now - HOUR).is_err());
    }

    /// 本物の GitHub を呼ばず、受け取った引数と本文を書き残す `gh` の代わり
    #[cfg(unix)]
    fn fake_gh(dir: &Path, pcs: &[RemotePc], delete_ok: bool) -> PathBuf {
        use std::os::unix::fs::PermissionsExt;
        let entries: Vec<Value> = pcs
            .iter()
            .map(|(status, file, sha)| {
                json!({"name": file, "oid": sha, "object": {"text": serde_json::to_string(status).unwrap()}})
            })
            .collect();
        std::fs::write(
            dir.join("reply.json"),
            json!({"data": {"repository": {"pcs": {"entries": entries}, "labels": null}}})
                .to_string(),
        )
        .unwrap();
        let path = dir.join("gh");
        std::fs::write(
            &path,
            format!(
                "#!/bin/sh\ncd '{}'\nif [ \"$2\" = graphql ]; then echo read >> calls; cat reply.json; exit 0; fi\necho \"$3 $4\" >> calls\ncat >> calls\necho >> calls\nexit {}\n",
                dir.display(),
                i32::from(!delete_ok)
            ),
        )
        .unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    #[cfg(unix)]
    #[test]
    fn removing_a_pc_deletes_only_its_file_with_the_sha_it_read() {
        let now = 100 * HOUR;
        let old = now - 5 * HOUR;
        let pcs = [remote_pc("gone", None, old), remote_pc("other", None, old)];
        let run = |delete_ok: bool, pc: &str, at: i64| {
            let dir = tempfile::tempdir().unwrap();
            let gh = fake_gh(dir.path(), &pcs, delete_ok);
            let result = remove_with(&gh, "o/r", "me.json", pc, at, now);
            (
                result,
                std::fs::read_to_string(dir.path().join("calls")).unwrap(),
            )
        };
        let (result, calls) = run(true, "gone", old);
        assert_eq!(result, Ok(()));
        let lines: Vec<&str> = calls.lines().collect();
        assert_eq!(
            lines[..2],
            ["read", "DELETE repos/o/r/contents/pcs/gone.json"]
        );
        let body: Value = serde_json::from_str(lines[2]).unwrap();
        assert_eq!(body, json!({"message": "remove: gone", "sha": "sha-gone"}));
        assert_eq!(calls.matches("DELETE").count(), 1);

        // 見ていた時から更新されていれば、消す操作を呼ばない
        let (result, calls) = run(true, "gone", old - 1);
        assert!(result.is_err());
        assert_eq!(calls, "read\n");

        // 断られたら読み直して 1 回だけやり直す
        let (result, calls) = run(false, "gone", old);
        assert!(result.is_err());
        assert_eq!(calls.matches("read").count(), 2);
        assert_eq!(calls.matches("DELETE").count(), 2);
    }

    #[cfg(unix)]
    #[test]
    fn superseded_files_leave_the_list_only_when_deleted() {
        let now = 100 * HOUR;
        let (mine, my_file, _) = remote_pc("note2", Some("ts-2"), now);
        for delete_ok in [true, false] {
            let mut pcs = vec![
                remote_pc("Laptop", Some("ts-2"), now - 5 * HOUR),
                remote_pc("other", Some("ts-3"), now - 5 * HOUR),
            ];
            let dir = tempfile::tempdir().unwrap();
            let gh = fake_gh(dir.path(), &pcs, delete_ok);
            remove_superseded(&gh, "o/r", &mine, &my_file, &mut pcs);
            let left: Vec<&str> = pcs
                .iter()
                .map(|(status, _, _)| status.pc.as_str())
                .collect();
            let expected = if delete_ok {
                vec!["other"]
            } else {
                vec!["Laptop", "other"]
            };
            assert_eq!(left, expected);
            let calls = std::fs::read_to_string(dir.path().join("calls")).unwrap();
            assert_eq!(calls.matches("DELETE").count(), 1);
            assert!(calls.contains("pcs/laptop.json"));
        }
    }

    #[test]
    fn repo_must_be_owner_slash_name() {
        assert!(split_repo("tameto/cc-switch-status").is_ok());
        assert!(split_repo("cc-switch-status").is_err());
        assert!(split_repo("a/b/c").is_err());
    }
}
