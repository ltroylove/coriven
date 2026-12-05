// SECURITY (ADR-014 §mitigation, ADR-017):
// This module holds the tray's `cvn_` token in memory for the poll loop. The
// token is never logged and never returned to the webview. Its durable copy is
// in the OS secure store, written only through `secure_store.rs`.
//
// Token lifecycle:
//   no_token       ──set_token()──>    token_set
//   token_set      ──forget_token()──> no_token
//   token_set      ──401 from apps/local (mark_refused)──> token_refused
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

    /// `apps/local` refused the token (401): clear it → `TokenRefused`.
    pub fn mark_refused(&self) {
        let mut inner = self.lock();
        inner.token = None;
        inner.status = AuthStatus::TokenRefused;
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
    token: String,
    api_base_url: Option<String>,
    state: State<'_, AuthState>,
    poll_state: State<'_, crate::SharedPollState>,
) -> Result<(), String> {
    let token = token.trim().to_string();
    if token.is_empty() {
        return Err("token is empty".to_string());
    }
    set_poll_base_url(&poll_state.0, api_base_url);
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

fn set_poll_base_url(poll_state: &Arc<Mutex<crate::poll::PollState>>, api_base_url: Option<String>) {
    let Some(url) = api_base_url.map(|u| u.trim().trim_end_matches('/').to_string()) else {
        return;
    };
    if url.is_empty() {
        return;
    }
    if let Ok(mut ps) = poll_state.lock() {
        ps.api_base_url = url;
    }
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
        s.mark_refused();
        let inner = s.0.lock().unwrap();
        assert_eq!(inner.status, AuthStatus::TokenRefused);
        assert!(inner.token.is_none());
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
        set_poll_base_url(&ps, Some("http://127.0.0.1:3201/".to_string()));
        assert_eq!(ps.lock().unwrap().api_base_url, "http://127.0.0.1:3201");
    }
}
