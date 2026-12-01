use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};
use tauri_plugin_updater::UpdaterExt;

/// Minimum time between background update checks. Manual checks bypass this.
const CHECK_INTERVAL_SECS: i64 = 24 * 60 * 60;
/// Network timeout for a single manifest request.
const CHECK_TIMEOUT_SECS: u64 = 10;
/// A release must be at least this old before auto-update installs it, so a
/// broken release cannot reach everyone within minutes of being published.
const MIN_AUTO_INSTALL_AGE_SECS: i64 = 24 * 60 * 60;
const STATE_FILE: &str = "update-state.json";

/// Serializes manifest requests so concurrent callers share a single network hit.
static CHECK_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
static UPDATE_BUSY: AtomicBool = AtomicBool::new(false);
static STARTUP_CHECK_ATTEMPTED: AtomicBool = AtomicBool::new(false);
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct CanonicalUpdateState {
    pub seq: u64,
    pub result: UpdateCheckResult,
}

static UPDATE_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(1);
static CHECK_EPOCH: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
static CANONICAL_STATE: Mutex<Option<CanonicalUpdateState>> = Mutex::new(None);

pub fn commit_update_state_core<F>(mut res: UpdateCheckResult, emit_fn: F) -> UpdateCheckResult
where
    F: FnOnce(&UpdateCheckResult),
{
    let next_seq = UPDATE_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    res.seq = next_seq;
    if let Ok(mut state_lock) = CANONICAL_STATE.lock() {
        *state_lock = Some(CanonicalUpdateState {
            seq: next_seq,
            result: res.clone(),
        });
    }
    emit_fn(&res);
    res
}

pub fn commit_update_state(app: &AppHandle, res: UpdateCheckResult) -> UpdateCheckResult {
    commit_update_state_core(res, |r| {
        let _ = app.emit("update-available", r);
    })
}

#[cfg(test)]
pub fn commit_update_state_test(res: UpdateCheckResult) -> UpdateCheckResult {
    commit_update_state_core(res, |_| {})
}

#[cfg(test)]
pub fn reset_update_state_test() {
    STARTUP_CHECK_ATTEMPTED.store(false, Ordering::SeqCst);
    CHECK_EPOCH.store(0, Ordering::SeqCst);
    if let Ok(mut state_lock) = CANONICAL_STATE.lock() {
        *state_lock = None;
    }
}

#[derive(Clone, Default, Serialize, Deserialize, Debug, PartialEq)]
pub struct UpdateCheckResult {
    pub available: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub configured: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    #[serde(default)]
    pub seq: u64,
}

#[derive(Default, Serialize, Deserialize)]
struct PersistedUpdateState {
    last_check: i64,
    app_version: String,
    version: String,
    date: String,
}

fn now_secs() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn state_path(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .app_config_dir()
        .ok()
        .map(|dir| dir.join(STATE_FILE))
}

fn read_state(app: &AppHandle) -> PersistedUpdateState {
    state_path(app)
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|content| serde_json::from_str(&content).ok())
        .unwrap_or_default()
}

fn write_state(app: &AppHandle, state: &PersistedUpdateState) {
    if let Some(path) = state_path(app) {
        if let Some(parent) = path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if let Ok(content) = serde_json::to_string(state) {
            let _ = std::fs::write(path, content);
        }
    }
}

#[allow(dead_code)]
fn result_from_state(state: &PersistedUpdateState) -> UpdateCheckResult {
    if state.version.is_empty() {
        return UpdateCheckResult {
            available: false,
            status: Some("uptodate".into()),
            ..Default::default()
        };
    }
    UpdateCheckResult {
        available: true,
        configured: None,
        version: Some(state.version.clone()),
        date: (!state.date.is_empty()).then(|| state.date.clone()),
        body: None,
        status: Some("available".into()),
        error: None,
        seq: 0,
    }
}

/// Returns a cached result only when:
/// 1. The check was made against the currently running version, AND
/// 2. It has not expired, AND
/// 3. If the cache on disk is negative (no update), it only suppresses checks
///    within the same process session (after startup check has attempted).
fn cached_result(app: &AppHandle) -> Option<UpdateCheckResult> {
    // Before the startup check has completed in this process instance,
    // disk cache from a previous session must never bypass the network check.
    if !STARTUP_CHECK_ATTEMPTED.load(Ordering::SeqCst) {
        return None;
    }
    let state = read_state(app);
    if state.last_check == 0 || now_secs() - state.last_check >= CHECK_INTERVAL_SECS {
        return None;
    }
    let current_ver = app.package_info().version.to_string();
    if state.app_version != current_ver {
        return None;
    }
    if !state.version.is_empty() && state.version == current_ver {
        return None;
    }
    if let Ok(state_lock) = CANONICAL_STATE.lock() {
        if let Some(ref st) = *state_lock {
            return Some(st.result.clone());
        }
    }
    None
}

pub fn release_is_old_enough(result: &UpdateCheckResult) -> bool {
    match result.date.as_deref().and_then(parse_rfc3339_utc) {
        Some(published) => now_secs() - published >= MIN_AUTO_INSTALL_AGE_SECS,
        None => false,
    }
}

/// Coordinates concurrent update checks so that callers arriving while a check
/// is in flight coalesce and share the exact result (or error) from a single network check.
///
/// Consistency invariants:
/// 1. `_guard` (tokio::sync::MutexGuard) is held throughout the fetch, commit, and publication.
/// 2. `CANONICAL_STATE` and persistence are committed BEFORE incrementing `epoch_atomic`.
/// 3. No `std::sync::MutexGuard` is held across `.await` points.
/// 4. Once `_guard` is released, subsequent checks see `epoch_atomic == epoch_before_lock` and
///    initiate a new check as expected.
pub async fn execute_singleflight<Fut, F, CommitFn, PostCommitFn>(
    epoch_atomic: &std::sync::atomic::AtomicU64,
    lock: &tokio::sync::Mutex<()>,
    read_canonical: impl Fn() -> Option<Result<UpdateCheckResult, String>>,
    commit_fn: CommitFn,
    post_commit_fn: PostCommitFn,
    fetch_fn: F,
) -> Result<UpdateCheckResult, String>
where
    F: FnOnce() -> Fut,
    Fut: std::future::Future<Output = Result<UpdateCheckResult, String>>,
    CommitFn: FnOnce(UpdateCheckResult) -> UpdateCheckResult,
    PostCommitFn: FnOnce(&UpdateCheckResult),
{
    let epoch_before_lock = epoch_atomic.load(Ordering::SeqCst);
    let _guard = lock.lock().await;

    // If another caller finished while we were waiting for the lock,
    // share their exact result (or error).
    if epoch_atomic.load(Ordering::SeqCst) > epoch_before_lock {
        if let Some(res) = read_canonical() {
            return res;
        }
    }

    let fetch_res = fetch_fn().await;
    match fetch_res {
        Ok(raw_res) => {
            let committed = commit_fn(raw_res);
            post_commit_fn(&committed);
            epoch_atomic.fetch_add(1, Ordering::SeqCst);
            Ok(committed)
        }
        Err(err_str) => {
            let err_res = UpdateCheckResult {
                available: false,
                configured: Some(true),
                status: Some("error".into()),
                error: Some(err_str.clone()),
                ..Default::default()
            };
            let committed = commit_fn(err_res);
            post_commit_fn(&committed);
            epoch_atomic.fetch_add(1, Ordering::SeqCst);
            Err(err_str)
        }
    }
}

/// Checks for an update at most once per `CHECK_INTERVAL_SECS` unless `force`
/// is set. Development builds skip the automatic network check because their
/// version never tracks releases; manual checks still work.
pub async fn check(app: &AppHandle, force: bool) -> Result<UpdateCheckResult, String> {
    if ensure_update_configuration(app).is_err() {
        if force { return Err("updater_not_configured".into()); }
        return Ok(commit_update_state(app, unconfigured_result()));
    }
    if !is_installed_copy() {
        return Ok(commit_update_state(app, UpdateCheckResult::default()));
    }
    if !force {
        if let Some(cached) = cached_result(app) {
            return Ok(cached);
        }
        #[cfg(debug_assertions)]
        {
            return Ok(UpdateCheckResult::default());
        }
    }

    let app_for_commit = app.clone();
    let app_for_post = app.clone();
    let app_for_fetch = app.clone();

    execute_singleflight(
        &CHECK_EPOCH,
        &CHECK_LOCK,
        || {
            if let Ok(state_lock) = CANONICAL_STATE.lock() {
                if let Some(ref st) = *state_lock {
                    if let Some(ref err) = st.result.error {
                        return Some(Err(err.clone()));
                    }
                    return Some(Ok(st.result.clone()));
                }
            }
            None
        },
        move |res| commit_update_state(&app_for_commit, res),
        move |committed| {
            STARTUP_CHECK_ATTEMPTED.store(true, Ordering::SeqCst);
            write_state(
                &app_for_post,
                &PersistedUpdateState {
                    last_check: now_secs(),
                    app_version: app_for_post.package_info().version.to_string(),
                    version: if committed.available { committed.version.clone().unwrap_or_default() } else { String::new() },
                    date: if committed.available { committed.date.clone().unwrap_or_default() } else { String::new() },
                },
            );
        },
        || async move {
            let updater = app_for_fetch.updater().map_err(|e| e.to_string())?;
            let check_res = tokio::time::timeout(Duration::from_secs(CHECK_TIMEOUT_SECS), updater.check())
                .await
                .map_err(|_| "update check timed out".to_string())?
                .map_err(|e| e.to_string())?;

            let current_ver = app_for_fetch.package_info().version.to_string();
            let raw_res = match &check_res {
                Some(update) => {
                    let is_newer = update.version != current_ver;
                    UpdateCheckResult {
                        available: is_newer,
                        configured: Some(true),
                        version: if is_newer { Some(update.version.clone()) } else { None },
                        date: update
                            .raw_json
                            .get("pub_date")
                            .and_then(|value| value.as_str())
                            .map(str::to_string),
                        body: update.body.clone(),
                        status: Some(if is_newer { "available".to_string() } else { "uptodate".to_string() }),
                        error: None,
                        ..Default::default()
                    }
                }
                None => UpdateCheckResult {
                    available: false,
                    configured: Some(true),
                    version: None,
                    date: None,
                    body: None,
                    status: Some("uptodate".to_string()),
                    error: None,
                    ..Default::default()
                },
            };
            Ok(raw_res)
        },
    ).await
}

/// Downloads and installs the available update. On Windows the updater plugin
/// launches the NSIS installer and terminates this process, which then
/// relaunches the app; on other platforms this returns after restarting.
pub async fn install(app: &AppHandle) -> Result<(), String> {
    if ensure_update_configuration(app).is_err() {
        let _ = app.emit("auto-update-status", serde_json::json!({ "status": "done" }));
        return Err("updater_not_configured".into());
    }
    if !is_installed_copy() {
        let _ = app.emit("auto-update-status", serde_json::json!({ "status": "done" }));
        return Err("Updates require an installed release build".into());
    }
    ensure_update_configuration(app)?;
    if UPDATE_BUSY.swap(true, Ordering::SeqCst) {
        return Err("an update is already in progress".to_string());
    }
    let result = install_inner(app).await;
    UPDATE_BUSY.store(false, Ordering::SeqCst);
    if let Err(e) = &result {
        crate::diagnostics::log(&format!("update install failed: {e}"));
    }
    result
}

// Adapted from Nectar 1.9.1 is_installed_copy; debug builds are always excluded.
fn is_installed_copy() -> bool {
    !cfg!(debug_assertions) && std::env::current_exe().ok()
        .and_then(|p| p.parent().map(PathBuf::from))
        .is_some_and(|dir| crate::uninstall_registry::install_scope(&dir).is_some())
}

fn unconfigured_result() -> UpdateCheckResult {
    UpdateCheckResult { configured: Some(false), ..Default::default() }
}

fn ensure_update_configuration(app: &AppHandle) -> Result<(), String> {
    if crate::update_policy::configured(app.config().plugins.0.get("updater")) { Ok(()) }
    else { Err("updater_not_configured".into()) }
}

fn installer_scope_args() -> Vec<String> {
    let Some(dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(PathBuf::from)) else { return Vec::new() };
    let Some(all_users) = crate::uninstall_registry::install_scope(&dir) else { return Vec::new() };
    vec![
        if all_users { "/ALLUSERS" } else { "/CURRENTUSER" }.to_string(),
        format!("/D={}", dir.display()),
    ]
}

fn install_needs_unavailable_elevation() -> bool {
    let Some(dir) = std::env::current_exe().ok().and_then(|p| p.parent().map(PathBuf::from)) else { return false };
    crate::uninstall_registry::install_scope(&dir) == Some(true) && !crate::native_uninstall::is_elevated()
}

async fn install_inner(app: &AppHandle) -> Result<(), String> {
    // Hold the check lock so a concurrent check cannot mutate state mid-install.
    let _guard = CHECK_LOCK.lock().await;

    ensure_update_configuration(app)?;
    let hook_handle = app.clone();
    let updater = app
        .updater_builder()
        .installer_args(installer_scope_args())
        .on_before_exit(move || {
            crate::state::SHUTTING_DOWN.store(true, Ordering::Relaxed);
            let _ = hook_handle.emit("auto-update-status", serde_json::json!({ "status": "installing" }));
            hook_handle.cleanup_before_exit();
        })
        .build()
        .map_err(|e| e.to_string())?;

    let update = updater
        .check()
        .await
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "no update available".to_string())?;

    let _ = app.emit("auto-update-status", serde_json::json!({ "status": "downloading", "progress": 0 }));

    let progress_handle = app.clone();
    let downloaded = Arc::new(AtomicU64::new(0));
    let downloaded_cb = downloaded.clone();
    update
        .download_and_install(
            move |chunk_len, total| {
                let current = downloaded_cb.fetch_add(chunk_len as u64, Ordering::Relaxed) + chunk_len as u64;
                if let Some(total) = total {
                    if total > 0 {
                        let progress = (current.saturating_mul(100) / total) as u32;
                        let _ = progress_handle.emit(
                            "auto-update-status",
                            serde_json::json!({ "status": "downloading", "progress": progress }),
                        );
                    }
                }
            },
            || {},
        )
        .await
        .map_err(|e| e.to_string())?;

    // Windows: `download_and_install` launches the installer and exits inside
    // the plugin, so this is only reached on other platforms.
    #[cfg(not(windows))]
    {
        let _ = app.emit("auto-update-status", serde_json::json!({ "status": "done" }));
        app.restart()
    }

    #[cfg(windows)]
    Ok(())
}

/// Startup entry point: always checks so the UI can show an update badge, and
/// auto-installs only when the user enabled it and the release has aged.
pub async fn run_startup_check(app: AppHandle) {
    if ensure_update_configuration(&app).is_err() {
        commit_update_state(&app, unconfigured_result());
        let _ = app.emit("auto-update-status", serde_json::json!({ "status": "done" }));
        return;
    }
    let auto_update = crate::utils::get_setting_str(&app, "nectar-auto-update").as_deref() == Some("true");

    if auto_update {
        let _ = app.emit("auto-update-status", serde_json::json!({ "status": "checking" }));
    }

    let result = match check(&app, false).await {
        Ok(result) => result,
        Err(_e) => {
            if auto_update {
                let _ = app.emit("auto-update-status", serde_json::json!({ "status": "done" }));
            }
            // Note: check() already committed the error state and emitted update-available with official seq!
            return;
        }
    };

    if !result.available {
        if auto_update {
            let _ = app.emit("auto-update-status", serde_json::json!({ "status": "done" }));
        }
        return;
    }

    if auto_update && release_is_old_enough(&result) && !is_installed_copy() {
        let _ = app.emit("auto-update-status", serde_json::json!({ "status": "done" }));
    } else if auto_update && release_is_old_enough(&result) && install_needs_unavailable_elevation() {
        crate::diagnostics::log("auto-update: skipping silent install, all-users install needs elevation this process doesn't have; leaving update available for manual install");
        let _ = app.emit("auto-update-status", serde_json::json!({ "status": "done" }));
    } else if auto_update && release_is_old_enough(&result) {
        // On Windows this never returns: the installer exits the process.
        if install(&app).await.is_err() {
            let _ = app.emit("auto-update-status", serde_json::json!({ "status": "done" }));
        }
    } else if auto_update {
        let _ = app.emit("auto-update-status", serde_json::json!({ "status": "done" }));
    }
}

#[tauri::command]
pub async fn check_for_updates(app: AppHandle, force: bool) -> Result<UpdateCheckResult, String> {
    check(&app, force).await
}

#[tauri::command]
pub async fn install_update(app: AppHandle) -> Result<(), String> {
    install(&app).await
}

#[tauri::command]
pub fn get_update_state(app: AppHandle) -> UpdateCheckResult {
    if ensure_update_configuration(&app).is_err() {
        let mut r = unconfigured_result();
        r.seq = 1;
        return r;
    }
    if let Ok(state_lock) = CANONICAL_STATE.lock() {
        if let Some(ref st) = *state_lock {
            return st.result.clone();
        }
    }
    UpdateCheckResult {
        available: false,
        configured: Some(true),
        version: None,
        date: None,
        body: None,
        status: Some(if STARTUP_CHECK_ATTEMPTED.load(Ordering::SeqCst) { "uptodate".into() } else { "idle".into() }),
        error: None,
        seq: 1,
    }
}

fn parse_rfc3339_utc(value: &str) -> Option<i64> {
    if value.len() < 20 || !value.ends_with('Z') {
        return None;
    }
    let bytes = value.as_bytes();
    if bytes[4] != b'-' || bytes[7] != b'-' || bytes[10] != b'T' {
        return None;
    }
    let year: i64 = value.get(0..4)?.parse().ok()?;
    let month: i64 = value.get(5..7)?.parse().ok()?;
    let day: i64 = value.get(8..10)?.parse().ok()?;
    let hour: i64 = value.get(11..13)?.parse().ok()?;
    let minute: i64 = value.get(14..16)?.parse().ok()?;
    let second: i64 = value.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&month) || !(1..=31).contains(&day) || hour > 23 || minute > 59 || second > 60 {
        return None;
    }
    let days = days_from_civil(year, month, day);
    Some(days * 86_400 + hour * 3_600 + minute * 60 + second)
}

/// Howard Hinnant's days-from-civil algorithm.
fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let year = if month <= 2 { year - 1 } else { year };
    let era = if year >= 0 { year } else { year - 399 } / 400;
    let year_of_era = year - era * 400;
    let shifted_month = if month > 2 { month - 3 } else { month + 9 };
    let day_of_year = (153 * shifted_month + 2) / 5 + day - 1;
    let day_of_era = year_of_era * 365 + year_of_era / 4 - year_of_era / 100 + day_of_year;
    era * 146_097 + day_of_era - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    // Every test touching the process-wide updater state must hold this guard.
    static UPDATE_STATE_TEST_LOCK: Mutex<()> = Mutex::new(());

    async fn assert_follower_waiting<F: std::future::Future>(mut follower: std::pin::Pin<&mut F>) {
        // The leader holds the mutex. A real poll must snapshot the epoch and
        // register the follower's lock wait before the leader may publish.
        std::future::poll_fn(|cx| {
            assert!(follower.as_mut().poll(cx).is_pending(), "Follower must wait for the active flight");
            std::task::Poll::Ready(())
        }).await;
    }

    #[test]
    fn parses_tauri_action_pub_date() {
        assert_eq!(parse_rfc3339_utc("1970-01-01T00:00:00Z"), Some(0));
        assert_eq!(parse_rfc3339_utc("2026-09-13T18:14:46Z"), Some(1_789_323_286));
        assert_eq!(parse_rfc3339_utc("2026-09-13T18:14:46.123Z"), Some(1_789_323_286));
    }

    #[test]
    fn rejects_non_utc_and_malformed_dates() {
        assert_eq!(parse_rfc3339_utc("2026-09-13T18:14:46+02:00"), None);
        assert_eq!(parse_rfc3339_utc("not-a-date"), None);
        assert_eq!(parse_rfc3339_utc("2026-13-40T99:99:99Z"), None);
    }

    #[test]
    fn computes_civil_days() {
        assert_eq!(days_from_civil(1970, 1, 1), 0);
        assert_eq!(days_from_civil(2026, 9, 13), 20_709);
    }

    #[test]
    fn commit_update_state_monotonic_sequence_and_snapshot_equality() {
        let _guard = UPDATE_STATE_TEST_LOCK.lock().unwrap();
        let initial = UpdateCheckResult {
            available: true,
            version: Some("1.0.1".into()),
            status: Some("available".into()),
            ..Default::default()
        };
        let committed1 = commit_update_state_test(initial);
        assert!(committed1.seq >= 2, "First commit must have seq >= 2");
        assert_eq!(committed1.version, Some("1.0.1".into()));

        // Second commit for a newer check has strictly greater sequence
        let second = UpdateCheckResult {
            available: false,
            status: Some("uptodate".into()),
            ..Default::default()
        };
        let committed2 = commit_update_state_test(second);
        assert!(committed2.seq > committed1.seq, "Subsequent commit must have strictly greater seq");

        // Canonical state must store this exact sequence
        let state_lock = CANONICAL_STATE.lock().unwrap();
        let st = state_lock.as_ref().unwrap();
        assert_eq!(st.seq, committed2.seq);
        assert_eq!(st.result, committed2);
    }

    #[test]
    fn startup_check_attempted_guards_against_stale_cache() {
        let _guard = UPDATE_STATE_TEST_LOCK.lock().unwrap();
        reset_update_state_test();
        assert!(!STARTUP_CHECK_ATTEMPTED.load(Ordering::SeqCst), "Process starts with startup check not attempted");
    }

    #[test]
    fn singleflight_coalesces_concurrent_success_and_shares_single_network_call() {
        tauri::async_runtime::block_on(async {
            use std::sync::Arc;
            use tokio::sync::Barrier;

            let epoch = Arc::new(std::sync::atomic::AtomicU64::new(0));
            let lock = Arc::new(tokio::sync::Mutex::new(()));
            let canonical = Arc::new(std::sync::Mutex::new(None));
            let fetch_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));

            let barrier_start = Arc::new(Barrier::new(2));
            let barrier_finish = Arc::new(Barrier::new(2));

            let ep1 = epoch.clone();
            let lk1 = lock.clone();
            let can1 = canonical.clone();
            let fc1 = fetch_count.clone();
            let bs1 = barrier_start.clone();
            let bf1 = barrier_finish.clone();

            let task1 = tauri::async_runtime::spawn(async move {
                execute_singleflight(
                    &ep1,
                    &lk1,
                    || can1.lock().unwrap().clone(),
                    |res| {
                        let mut can = can1.lock().unwrap();
                        *can = Some(Ok(res.clone()));
                        res
                    },
                    |_| {},
                    || async move {
                        fc1.fetch_add(1, Ordering::SeqCst);
                        bs1.wait().await;
                        bf1.wait().await;
                        Ok(UpdateCheckResult {
                            available: true,
                            version: Some("1.0.2".into()),
                            status: Some("available".into()),
                            seq: 2,
                            ..Default::default()
                        })
                    },
                ).await
            });

            barrier_start.wait().await;

            let ep2 = epoch.clone();
            let lk2 = lock.clone();
            let can2 = canonical.clone();
            let fc2 = fetch_count.clone();

            let mut follower = Box::pin(execute_singleflight(
                    &ep2,
                    &lk2,
                    || can2.lock().unwrap().clone(),
                    |res| res,
                    |_| {},
                    || async move {
                        fc2.fetch_add(1, Ordering::SeqCst);
                        Ok(UpdateCheckResult {
                            available: false,
                            status: Some("uptodate".into()),
                            seq: 999,
                            ..Default::default()
                        })
                    },
            ));
            assert_follower_waiting(follower.as_mut()).await;
            assert_eq!(epoch.load(Ordering::SeqCst), 0, "Leader has not published yet");

            barrier_finish.wait().await;

            let res1 = task1.await.unwrap().expect("task1 should succeed");
            let res2 = follower.await.expect("follower should succeed");

            assert_eq!(fetch_count.load(Ordering::SeqCst), 1, "Exactly one underlying fetch must run");
            assert_eq!(res1.version, Some("1.0.2".into()));
            assert_eq!(res2.version, Some("1.0.2".into()));
            assert_eq!(res1.seq, res2.seq);
            assert_eq!(res1, res2);
            assert_eq!(epoch.load(Ordering::SeqCst), 1);
        });
    }

    #[test]
    fn singleflight_coalesces_concurrent_error_and_shares_result() {
        tauri::async_runtime::block_on(async {
            use std::sync::Arc;
            use tokio::sync::Barrier;

            let epoch = Arc::new(std::sync::atomic::AtomicU64::new(0));
            let lock = Arc::new(tokio::sync::Mutex::new(()));
            let canonical = Arc::new(std::sync::Mutex::new(None));
            let fetch_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));

            let barrier_start = Arc::new(Barrier::new(2));
            let barrier_finish = Arc::new(Barrier::new(2));

            let ep1 = epoch.clone();
            let lk1 = lock.clone();
            let can1 = canonical.clone();
            let fc1 = fetch_count.clone();
            let bs1 = barrier_start.clone();
            let bf1 = barrier_finish.clone();

            let task1 = tauri::async_runtime::spawn(async move {
                execute_singleflight(
                    &ep1,
                    &lk1,
                    || can1.lock().unwrap().clone(),
                    |res| {
                        let mut can = can1.lock().unwrap();
                        let err = res.error.clone().unwrap_or_else(|| "error".into());
                        *can = Some(Err(err));
                        res
                    },
                    |_| {},
                    || async move {
                        fc1.fetch_add(1, Ordering::SeqCst);
                        bs1.wait().await;
                        bf1.wait().await;
                        Err("connection timed out".to_string())
                    },
                ).await
            });

            barrier_start.wait().await;

            let ep2 = epoch.clone();
            let lk2 = lock.clone();
            let can2 = canonical.clone();
            let fc2 = fetch_count.clone();

            let mut follower = Box::pin(execute_singleflight(
                    &ep2,
                    &lk2,
                    || can2.lock().unwrap().clone(),
                    |res| res,
                    |_| {},
                    || async move {
                        fc2.fetch_add(1, Ordering::SeqCst);
                        Err("duplicate fetch error".to_string())
                    },
            ));
            assert_follower_waiting(follower.as_mut()).await;
            assert_eq!(epoch.load(Ordering::SeqCst), 0, "Leader has not published yet");

            barrier_finish.wait().await;

            let res1 = task1.await.unwrap();
            let res2 = follower.await;

            assert_eq!(fetch_count.load(Ordering::SeqCst), 1, "Exactly one network attempt must occur");
            assert_eq!(res1.unwrap_err(), "connection timed out");
            assert_eq!(res2.unwrap_err(), "connection timed out");
            assert_eq!(epoch.load(Ordering::SeqCst), 1);
        });
    }

    #[test]
    fn singleflight_subsequent_call_after_completion_triggers_new_check() {
        tauri::async_runtime::block_on(async {
            use std::sync::Arc;

            let epoch = Arc::new(std::sync::atomic::AtomicU64::new(0));
            let lock = Arc::new(tokio::sync::Mutex::new(()));
            let canonical = Arc::new(std::sync::Mutex::new(None));
            let fetch_count = Arc::new(std::sync::atomic::AtomicUsize::new(0));

            // Flight 1
            let ep1 = epoch.clone();
            let lk1 = lock.clone();
            let can1 = canonical.clone();
            let fc1 = fetch_count.clone();
            let res1 = execute_singleflight(
                &ep1,
                &lk1,
                || can1.lock().unwrap().clone(),
                |res| {
                    *can1.lock().unwrap() = Some(Ok(res.clone()));
                    res
                },
                |_| {},
                || async move {
                    fc1.fetch_add(1, Ordering::SeqCst);
                    Ok(UpdateCheckResult {
                        available: true,
                        version: Some("1.0.1".into()),
                        seq: 1,
                        ..Default::default()
                    })
                },
            ).await.unwrap();

            assert_eq!(res1.version, Some("1.0.1".into()));
            assert_eq!(fetch_count.load(Ordering::SeqCst), 1);

            // Flight 2 (after flight 1 finished)
            let ep2 = epoch.clone();
            let lk2 = lock.clone();
            let can2 = canonical.clone();
            let fc2 = fetch_count.clone();
            let res2 = execute_singleflight(
                &ep2,
                &lk2,
                || can2.lock().unwrap().clone(),
                |res| {
                    *can2.lock().unwrap() = Some(Ok(res.clone()));
                    res
                },
                |_| {},
                || async move {
                    fc2.fetch_add(1, Ordering::SeqCst);
                    Ok(UpdateCheckResult {
                        available: true,
                        version: Some("1.0.2".into()),
                        seq: 2,
                        ..Default::default()
                    })
                },
            ).await.unwrap();

            assert_eq!(res2.version, Some("1.0.2".into()));
            assert_eq!(fetch_count.load(Ordering::SeqCst), 2, "Second check runs after first completes");
        });
    }
}
