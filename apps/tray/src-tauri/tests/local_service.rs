// The tray on the local service (A-3b): the requests it sends to `apps/local`
// and the token states, through the crate's public API only.
//
// AC6 is this file and the crate's unit tests passing under `cargo test`.

use coriven_tray_lib::{
    auth::{AuthState, AuthStatus},
    offline, poll, DEFAULT_API_BASE_URL,
};

fn header<'a>(request: &'a reqwest::Request, name: &str) -> Option<&'a str> {
    request.headers().get(name).and_then(|v| v.to_str().ok())
}

// AC1: build_due_request builds a GET to /api/tasks/due with Authorization: Bearer <token>
#[test]
fn ac1_due_request_is_a_get_to_tasks_due_with_the_bearer_token() {
    let client = reqwest::Client::new();
    let request = poll::build_due_request(&client, "http://127.0.0.1:3202", "cvn_test")
        .expect("the due request builds");

    assert_eq!(request.method(), reqwest::Method::GET);
    assert_eq!(request.url().as_str(), "http://127.0.0.1:3202/api/tasks/due");
    assert_eq!(header(&request, "authorization"), Some("Bearer cvn_test"));
}

// AC2: build_snooze_request builds a POST to /api/tasks/<id>/snooze with the bearer token and {"minutes": n}
#[test]
fn ac2_snooze_request_is_a_post_with_the_bearer_token_and_minutes() {
    let client = reqwest::Client::new();
    let request =
        offline::build_snooze_request(&client, "http://127.0.0.1:3202", "rem-1", 60, "cvn_test")
            .expect("the snooze request builds");

    assert_eq!(request.method(), reqwest::Method::POST);
    assert_eq!(
        request.url().as_str(),
        "http://127.0.0.1:3202/api/tasks/rem-1/snooze"
    );
    assert_eq!(header(&request, "authorization"), Some("Bearer cvn_test"));

    let body = request
        .body()
        .and_then(|b| b.as_bytes())
        .expect("the snooze request has a body");
    let json: serde_json::Value = serde_json::from_slice(body).expect("the body is JSON");
    assert_eq!(json["minutes"], 60);
}

// AC3: set_token / forget_token / poll_token
#[test]
fn ac3_set_and_forget_token() {
    let state = AuthState::new();
    assert_eq!(state.status(), AuthStatus::NoToken);
    assert_eq!(state.poll_token(), None);

    state.set_token("cvn_x".to_string());
    assert_eq!(state.status(), AuthStatus::TokenSet);
    assert_eq!(state.poll_token(), Some("cvn_x".to_string()));

    state.forget_token();
    assert_eq!(state.status(), AuthStatus::NoToken);
    assert_eq!(state.poll_token(), None);
}

// AC4: mark_refused pauses polling until set_token; token_refused / token_set serialise without the token
#[test]
fn ac4_a_refused_token_pauses_polling_until_a_new_one_is_set() {
    let state = AuthState::new();
    state.set_token("cvn_old".to_string());

    assert!(state.mark_refused("cvn_old"));
    assert_eq!(state.status(), AuthStatus::TokenRefused);
    assert_eq!(state.poll_token(), None);
    let refused = serde_json::to_string(&state.view()).unwrap();
    assert!(refused.contains("\"token_refused\""), "{refused}");
    assert!(!refused.contains("cvn_old"), "{refused}");

    state.set_token("cvn_new".to_string());
    assert_eq!(state.status(), AuthStatus::TokenSet);
    assert_eq!(state.poll_token(), Some("cvn_new".to_string()));
    let set = serde_json::to_string(&state.view()).unwrap();
    assert!(set.contains("\"token_set\""), "{set}");
    assert!(!set.contains("cvn_new"), "{set}");
}

// AC5: DEFAULT_API_BASE_URL is http://127.0.0.1:3202
#[test]
fn ac5_the_default_api_base_url_is_the_daily_instance() {
    assert_eq!(DEFAULT_API_BASE_URL, "http://127.0.0.1:3202");
}
