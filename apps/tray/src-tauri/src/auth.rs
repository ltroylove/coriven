// SECURITY (ADR-014 §mitigation, ADR-017):
// This module holds the tray's `cvn_` token in memory for the poll loop. The
// token is never logged and never returned to the webview. Its durable copy is
// in the OS secure store, written only through `secure_store.rs`.
//
// Token lifecycle:
//   no_token       ──set_token()──>    token_set
//   token_set      ──forget_token()──> no_token
//   token_set      ──401 for the held token (mark_refused)──> token_refused
//   token_refused  ──set_token()──>    token_set
// Polling runs only in `token_set`; `token_refused` pauses it until a new token is set.

use std::sync::{Arc, Mutex};
use tauri::{command, State};

/// Token states visible to the tray shell and the webview.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AuthStatus {
    /// No token; the operator must paste one.
    NoToken,
    /// A token is held in memory and the poll loop uses it.
    TokenSet,
    /// `apps/local` answered 401: the token was cleared and polling is paused.
    TokenRefused,
}

/// Inner mutable state, guarded by a Mutex so it can be shared across the
/// Tauri command handlers and the poll loop.
#[derive(Debug)]
pub(crate) struct AuthStateInner {
    status: AuthStatus,
    /// In-memory token. NEVER logged. Not serialised (no Serialize derive here).
    token: Option<String>,
}

/// Managed auth state, stored in the Tauri app's managed state map.
pub struct AuthState(pub(crate) Mutex<AuthStateInner>);

impl Default for AuthState {
    fn default() -> Self {
        Self::new()
    }
}

impl AuthState {
    pub fn new() -> Self {
        AuthState(Mutex::new(AuthStateInner {
            status: AuthStatus::NoToken,
            token: None,
        }))
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, AuthStateInner> {
        // A poisoned lock still holds consistent data: every write below sets
        // `status` and `token` together.
        self.0.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Hold `token` for the poll loop → `TokenSet`.
    pub fn set_token(&self, token: String) {
        let mut inner = self.lock();
        inner.token = Some(token);
        inner.status = AuthStatus::TokenSet;
    }

    /// Clear the token → `NoToken`.
    pub fn forget_token(&self) {
        let mut inner = self.lock();
        inner.token = None;
        inner.status = AuthStatus::NoToken;
    }

    /// `apps/local` refused `refused`, the token a request was sent with (401):
    /// clear it → `TokenRefused`, but only while it is still the held token. A
    /// request that started before a new token was saved answers for the old one,
    /// and must not clear the new one. Returns whether the token was cleared.
    pub fn mark_refused(&self, refused: &str) -> bool {
        let mut inner = self.lock();
        if inner.token.as_deref() != Some(refused) {
            return false;
        }
        inner.token = None;
        inner.status = AuthStatus::TokenRefused;
        true
    }

    /// The token for a request, only in `TokenSet`. The caller must not log it.
    pub fn poll_token(&self) -> Option<String> {
        let inner = self.lock();
        match inner.status {
            AuthStatus::TokenSet => inner.token.clone(),
            _ => None,
        }
    }

    /// The current state.
    pub fn status(&self) -> AuthStatus {
        self.lock().status.clone()
    }

    /// The view the webview sees: the state, never the token.
    pub fn view(&self) -> AuthStatusView {
        AuthStatusView {
            status: self.status(),
        }
    }
}

/// Public view of the auth state returned to the webview (no token included).
#[derive(Debug, serde::Serialize)]
pub struct AuthStatusView {
    pub status: AuthStatus,
}

/// The current token state (safe to expose to the webview: contains no token).
#[command]
pub fn auth_status(state: State<'_, AuthState>) -> AuthStatusView {
    state.view()
}

/// Called by the webview after it saved a pasted token with `secure_store`.
/// Sets the token and, when `api_base_url` is given, the poll loop's base URL.
///
/// # Security
/// `token` is held in memory only and is NOT logged.
#[command]
pub fn set_token(
    app: tauri::AppHandle,
    token: String,
    api_base_url: Option<String>,
    state: State<'_, AuthState>,
    poll_state: State<'_, crate::SharedPollState>,
) -> Result<(), String> {
    let token = token.trim().to_string();
    if token.is_empty() {
        return Err("token is empty".to_string());
    }
    if let Some(url) = set_poll_base_url(&poll_state.0, api_base_url) {
        // Kept beside the token so a restart polls the same service (the token is
        // restored at startup without the webview, which holds `apiBaseUrl`).
        save_base_url(&saved_base_url_path(&app), &url);
    }
    state.set_token(token);
    eprintln!("[coriven-tray] auth: token set");
    Ok(())
}

/// Called by the webview after `secure_delete`: clears the in-memory token.
#[command]
pub fn forget_token(state: State<'_, AuthState>) -> Result<(), String> {
    state.forget_token();
    eprintln!("[coriven-tray] auth: token forgotten");
    Ok(())
}

/// A base URL trimmed of whitespace and trailing slashes; `None` when blank.
fn normalize_base_url(url: &str) -> Option<String> {
    let url = url.trim().trim_end_matches('/');
    (!url.is_empty()).then(|| url.to_string())
}

/// Set the poll loop's base URL; returns the URL set, or `None` when none was given.
fn set_poll_base_url(
    poll_state: &Arc<Mutex<crate::poll::PollState>>,
    api_base_url: Option<String>,
) -> Option<String> {
    let url = normalize_base_url(api_base_url.as_deref()?)?;
    if let Ok(mut ps) = poll_state.lock() {
        ps.api_base_url = url.clone();
    }
    Some(url)
}

/// The file in the app-data folder holding the base URL saved with the token.
/// It holds only the URL: no token.
pub(crate) fn saved_base_url_path(app: &tauri::AppHandle) -> std::path::PathBuf {
    use tauri::Manager;
    app.path()
        .app_data_dir()
        .unwrap_or_else(|_| std::path::PathBuf::from("."))
        .join("service-url.txt")
}

fn save_base_url(path: &std::path::Path, url: &str) {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    if let Err(e) = std::fs::write(path, url) {
        eprintln!("[coriven-tray] auth: could not save the service URL: {e}");
    }
}

/// The base URL saved with the token, if any.
pub(crate) fn load_saved_base_url(path: &std::path::Path) -> Option<String> {
    normalize_base_url(&std::fs::read_to_string(path).ok()?)
}

/// The poll loop's base URL at startup: `CORIVEN_WEB_URL` when set, else the URL
/// saved with the token, else `DEFAULT_API_BASE_URL`.
pub fn startup_base_url(env_url: Option<String>, saved_url: Option<String>) -> String {
    env_url
        .as_deref()
        .and_then(normalize_base_url)
        .or(saved_url)
        .unwrap_or_else(|| crate::DEFAULT_API_BASE_URL.to_string())
}

// ---------------------------------------------------------------------------
// Unit tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn initial_status_is_no_token() {
        let s = AuthState::new();
        let inner = s.0.lock().unwrap();
        assert_eq!(inner.status, AuthStatus::NoToken);
        assert!(inner.token.is_none());
    }

    #[test]
    fn token_set_then_forgotten_clears_token() {
        let s = AuthState::new();
        s.set_token("cvn_abc".to_string());
        assert_eq!(s.0.lock().unwrap().token.as_deref(), Some("cvn_abc"));
        s.forget_token();
        let inner = s.0.lock().unwrap();
        assert_eq!(inner.status, AuthStatus::NoToken);
        assert!(inner.token.is_none());
    }

    #[test]
    fn refused_clears_token() {
        let s = AuthState::new();
        s.set_token("cvn_abc".to_string());
        assert!(s.mark_refused("cvn_abc"));
        let inner = s.0.lock().unwrap();
        assert_eq!(inner.status, AuthStatus::TokenRefused);
        assert!(inner.token.is_none());
    }

    #[test]
    fn a_refusal_of_an_old_token_keeps_the_new_one() {
        // A request sent with cvn_old answers 401 after cvn_new was saved.
        let s = AuthState::new();
        s.set_token("cvn_old".to_string());
        s.set_token("cvn_new".to_string());
        assert!(!s.mark_refused("cvn_old"));
        assert_eq!(s.status(), AuthStatus::TokenSet);
        assert_eq!(s.poll_token(), Some("cvn_new".to_string()));
    }

    #[test]
    fn a_refusal_after_forget_stays_no_token() {
        let s = AuthState::new();
        s.set_token("cvn_old".to_string());
        s.forget_token();
        assert!(!s.mark_refused("cvn_old"));
        assert_eq!(s.status(), AuthStatus::NoToken);
    }

    #[test]
    fn auth_status_view_excludes_token() {
        let s = AuthState::new();
        s.set_token("cvn_secret".to_string());
        let json = serde_json::to_string(&s.view()).unwrap();
        assert!(!json.contains("cvn_secret"));
        assert!(!json.contains("token\":"));
        assert!(json.contains("token_set"));
    }

    #[test]
    fn set_poll_base_url_trims_and_ignores_blank() {
        let ps = Arc::new(Mutex::new(crate::poll::PollState::new("http://127.0.0.1:3202".to_string())));
        set_poll_base_url(&ps, None);
        assert_eq!(ps.lock().unwrap().api_base_url, "http://127.0.0.1:3202");
        set_poll_base_url(&ps, Some("  ".to_string()));
        assert_eq!(ps.lock().unwrap().api_base_url, "http://127.0.0.1:3202");
        assert_eq!(
            set_poll_base_url(&ps, Some("http://127.0.0.1:3201/".to_string())),
            Some("http://127.0.0.1:3201".to_string())
        );
        assert_eq!(ps.lock().unwrap().api_base_url, "http://127.0.0.1:3201");
    }

    #[test]
    fn the_saved_base_url_survives_a_restart() {
        let dir = std::env::temp_dir().join(format!("coriven-tray-url-{}", std::process::id()));
        let path = dir.join("service-url.txt");
        let _ = std::fs::remove_file(&path);
        assert_eq!(load_saved_base_url(&path), None);

        save_base_url(&path, "http://127.0.0.1:3201");
        let saved = load_saved_base_url(&path);
        assert_eq!(saved.as_deref(), Some("http://127.0.0.1:3201"));
        // A restart without CORIVEN_WEB_URL polls the saved URL, not the default.
        assert_eq!(startup_base_url(None, saved.clone()), "http://127.0.0.1:3201");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn startup_base_url_prefers_the_env_then_the_saved_url_then_the_default() {
        let saved = Some("http://127.0.0.1:3201".to_string());
        assert_eq!(
            startup_base_url(Some("http://127.0.0.1:3203/".to_string()), saved.clone()),
            "http://127.0.0.1:3203"
        );
        assert_eq!(startup_base_url(Some(" ".to_string()), saved.clone()), "http://127.0.0.1:3201");
        assert_eq!(startup_base_url(None, None), crate::DEFAULT_API_BASE_URL);
    }
}
