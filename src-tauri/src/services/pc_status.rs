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
const GH_TIMEOUT: Duration = Duration::from_secs(25);
const CONFIG_FILE: &str = "blueish.json";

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
                reset_credits: quota
                    .as_ref()
                    .and_then(|q| q.reset_credits.as_ref())
                    .map(|credits| credits.expires_at.len()),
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
    }
}

/// 書き直すかどうかを決める時に比べる部分（取得時刻の揺れや 1% 未満の差では書き直さない）
fn significant(status: &PcStatus) -> Value {
    json!({
        "pc": status.pc,
        "current": status.current_account,
        "accounts": status.accounts.iter().map(|a| json!([
            a.id,
            a.email,
            a.weekly_pct.map(f64::round),
            a.weekly_resets_at.as_deref().map(minute_of),
            a.session_pct.map(|p| (p / 5.0).round()),
            a.reset_credits,
            a.requires_reauth,
        ])).collect::<Vec<_>>(),
    })
}

/// `2026-12-26T13:00:00.123+00:00` → `2026-12-26T13:00`（秒以下の揺れを無視）
fn minute_of(at: &str) -> String {
    at.chars().take(16).collect()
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

struct GhOutput {
    ok: bool,
    stdout: Vec<u8>,
    stderr: String,
}

fn run_gh(gh: &Path, args: &[&str], stdin: Option<&[u8]>) -> Result<GhOutput, String> {
    let mut cmd = Command::new(gh);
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
        .map_err(|error| format!("gh を起動できません: {error}"))?;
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
                return Err("gh が時間内に終わりませんでした".to_string());
            }
            Err(error) => return Err(error.to_string()),
        }
    };
    Ok(GhOutput {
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

/// 全 PC の JSON を 1 回の GraphQL で読む。返りは (状況, file 名, blob の sha)。
fn fetch_all(gh: &Path, repo: &str) -> Result<Vec<(PcStatus, String, String)>, String> {
    let (owner, name) = split_repo(repo)?;
    let query = "query($owner:String!,$name:String!,$expr:String!){repository(owner:$owner,name:$name){object(expression:$expr){... on Tree{entries{name oid object{... on Blob{text}}}}}}}";
    let expr = format!("HEAD:{STATUS_DIR}");
    let out = run_gh(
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
        .pointer("/data/repository/object/entries")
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
    Ok(list)
}

fn current_sha(gh: &Path, repo: &str, file: &str) -> Option<String> {
    let out = run_gh(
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
        let mut body = json!({
            "message": format!("status: {}", status.pc),
            "content": base64::engine::general_purpose::STANDARD.encode(&content),
        });
        if let Some(sha) = &sha {
            body["sha"] = Value::String(sha.clone());
        }
        let body = serde_json::to_vec(&body).map_err(|error| error.to_string())?;
        let out = run_gh(
            gh,
            &[
                "api",
                "-X",
                "PUT",
                &format!("repos/{repo}/contents/{STATUS_DIR}/{file}"),
                "--input",
                "-",
                "--silent",
            ],
            Some(&body),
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

/// 読んで、要れば自分の分を書き、全 PC 分を返す。ブロックする（spawn_blocking から呼ぶ）。
pub fn sync(config: &LocalConfig, mine: PcStatus) -> PcStatusBoard {
    let repo = status_repo(config);
    let this_pc = mine.pc.clone();
    let file = file_name_for(&this_pc);
    let board = |pcs: Vec<PcStatus>, published: bool, error: Option<String>| PcStatusBoard {
        this_pc: this_pc.clone(),
        repo: repo.clone(),
        pcs,
        published,
        error,
    };
    let Some(gh) = gh_path() else {
        return board(
            vec![mine],
            false,
            Some(
                "gh が見つかりません。brew install gh と gh auth login を行ってください"
                    .to_string(),
            ),
        );
    };
    let remote = match fetch_all(&gh, &repo) {
        Ok(remote) => remote,
        Err(error) => return board(vec![mine], false, Some(error)),
    };
    let previous = remote.iter().find(|(_, name, _)| *name == file);
    let mut published = false;
    let mut error = None;
    if config.publish != Some(false) && needs_publish(previous.map(|(status, _, _)| status), &mine)
    {
        match publish(
            &gh,
            &repo,
            &file,
            &mine,
            previous.map(|(_, _, sha)| sha.clone()),
        ) {
            Ok(()) => published = true,
            Err(e) => error = Some(e),
        }
    }
    let mut pcs: Vec<PcStatus> = remote
        .into_iter()
        .filter(|(_, name, _)| *name != file)
        .map(|(status, _, _)| status)
        .collect();
    pcs.push(mine);
    pcs.sort_by(|a, b| a.pc.cmp(&b.pc));
    board(pcs, published, error)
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

    #[test]
    fn reset_credits_are_read_when_the_api_has_them() {
        let mut body = usage_body(100.0, "2026-12-26T13:00:00+00:00");
        body["some_codename"] = json!({
            "resets_total": 3,
            "resets_left_total": 2,
            "valid_until": "2027-01-31T00:00:00+00:00",
        });
        let status = collect("pc", None, vec![account("a", None, Some((body, 1)))], 1);
        assert_eq!(status.accounts[0].reset_credits, Some(2));

        let mut zero = usage_body(100.0, "2026-12-26T13:00:00+00:00");
        zero["some_codename"] = json!({"resets_total": 3, "resets_left_total": 0});
        let status = collect("pc", None, vec![account("a", None, Some((zero, 1)))], 1);
        assert_eq!(status.accounts[0].reset_credits, Some(0));

        let none = usage_body(100.0, "2026-12-26T13:00:00+00:00");
        let status = collect("pc", None, vec![account("a", None, Some((none, 1)))], 1);
        assert_eq!(status.accounts[0].reset_credits, None);
    }

    #[test]
    fn repo_must_be_owner_slash_name() {
        assert!(split_repo("tameto/cc-switch-status").is_ok());
        assert!(split_repo("cc-switch-status").is_err());
        assert!(split_repo("a/b/c").is_err());
    }
}
