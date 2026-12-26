//! BLUEISH 版: 全 PC の Claude Code の状況（[`crate::services::pc_status`]）。

use std::time::{SystemTime, UNIX_EPOCH};

use crate::commands::ClaudeAccountState;
use crate::services::claude_account::{snapshot, usage};
use crate::services::pc_status::{self, LocalAccount, PcStatusBoard};

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as i64
}

/// この PC の状況を組み立て、要れば非公開 repo へ書き、全 PC 分を返す。
/// 使用率はアプリが取ったもの（各カードの取得）か Claude Code のキャッシュを使い、ここでは新しく取らない。
#[tauri::command]
pub async fn pc_status_sync(
    app_state: tauri::State<'_, crate::store::AppState>,
    accounts_state: tauri::State<'_, ClaudeAccountState>,
) -> Result<PcStatusBoard, String> {
    let accounts = accounts_state.0.list().await;
    let data_dir = accounts_state.0.data_dir().to_path_buf();
    let live_quotas: Vec<_> = accounts
        .iter()
        .map(|account| {
            app_state
                .usage_cache
                .with_claude_account(&account.id, Clone::clone)
                .filter(|quota| quota.success)
        })
        .collect();
    tokio::task::spawn_blocking(move || {
        let config = pc_status::load_config(&crate::config::get_app_config_dir());
        let pc = pc_status::pc_name(&config);
        let default_slot = snapshot::store::Slot::default_slot();
        let current = snapshot::default_owner(&default_slot);
        let mut locals: Vec<LocalAccount> = accounts
            .into_iter()
            .zip(live_quotas)
            .map(|(account, live_quota)| {
                let account_uuid = account
                    .id
                    .split_once(':')
                    .map_or(account.id.as_str(), |(uuid, _)| uuid)
                    .to_string();
                let cached_usage = snapshot::account_slot(&data_dir, &account.id)
                    .and_then(|slot| usage::read_cached(&slot.global_config(), &account_uuid))
                    .map(|cached| (cached.utilization, cached.fetched_at_ms));
                LocalAccount {
                    id: account.id,
                    email: account.email,
                    plan: account.plan,
                    requires_reauth: account.requires_reauth,
                    live_quota,
                    cached_usage,
                }
            })
            .collect();
        // 今ログインしているアカウントがアプリに登録されていなければ、~/.claude.json から足す
        // （アプリにアカウントを登録していない PC でも、どのアカウントを使っているかと使用率が出る）
        if let Some(id) = current.as_deref() {
            if !locals.iter().any(|account| account.id == id) {
                if let Some(account) =
                    pc_status::current_login_account(&default_slot.global_config(), id)
                {
                    locals.push(account);
                }
            }
        }
        let mut mine = pc_status::collect(&pc, current, locals, now_ms());
        // Tailscale から PC の一覧（台数とオンラインかどうか）。アカウントは各 PC の書き出しから
        let tailnet = pc_status::tailnet_pcs();
        mine.tailnet_name = tailnet
            .iter()
            .find(|pc| pc.is_self)
            .map(|pc| pc.name.clone());
        pc_status::sync(&config, mine, tailnet)
    })
    .await
    .map_err(|error| error.to_string())
}

/// PC にラベルを付ける（空で外す）。共有 repo の labels.json に書き、全 PC で同じラベルが出る
#[tauri::command]
pub async fn pc_status_set_label(
    pc: String,
    label: String,
) -> Result<std::collections::BTreeMap<String, String>, String> {
    tokio::task::spawn_blocking(move || {
        let config = pc_status::load_config(&crate::config::get_app_config_dir());
        pc_status::set_label(&config, &pc, &label)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// 長く更新の無い PC を一覧から外す（共有 repo のその PC の file を消す）。
/// `updated_at` は画面で見ていた最終更新で、それから書き直されていれば外さない
#[tauri::command]
pub async fn pc_status_remove(pc: String, updated_at: i64) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let config = pc_status::load_config(&crate::config::get_app_config_dir());
        pc_status::remove_pc(&config, &pc, updated_at, now_ms())
    })
    .await
    .map_err(|error| error.to_string())?
}
