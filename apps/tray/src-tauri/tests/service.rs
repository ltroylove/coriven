// The tray starts the service and the worker (B-1): the config read, the commands,
// the start decision, the status labels and the exit transition, through the
// crate's public API only. Temp folders and a local listener; no real npm run, and
// never the owner's config file.

use std::{
    io::{Read, Write},
    net::TcpListener,
    path::{Path, PathBuf},
    time::{SystemTime, UNIX_EPOCH},
};

use coriven_tray_lib::service::{
    self, ConfigError, ServiceEvent, ServiceStatus, StartDecision,
};

const API_KEY: &str = "sk-ant-made-up-test-key-0000";

/// A fresh, empty folder under the OS temp folder.
fn temp_dir(name: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "coriven-tray-service-{name}-{}-{nanos}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn write_config(dir: &Path, body: &str) -> PathBuf {
    let path = dir.join("config.json");
    std::fs::write(&path, body).unwrap();
    path
}

fn assert_no_key(error: &ConfigError) {
    let shown = format!("{error}");
    let debugged = format!("{error:?}");
    assert!(!shown.contains(API_KEY), "{shown}");
    assert!(!debugged.contains(API_KEY), "{debugged}");
}

fn block_on<F: std::future::Future>(future: F) -> F::Output {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap()
        .block_on(future)
}

/// A local listener that answers 200 to `GET /api/health` and 404 to anything else.
fn health_listener() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        for stream in listener.incoming() {
            let Ok(mut stream) = stream else { continue };
            let mut buf = [0u8; 2048];
            let n = stream.read(&mut buf).unwrap_or(0);
            let request = String::from_utf8_lossy(&buf[..n]);
            let response = if request.starts_with("GET /api/health ") {
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}"
            } else {
                "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
            };
            let _ = stream.write_all(response.as_bytes());
        }
    });
    url
}

/// The URL of a port nothing listens on.
fn nothing_listening() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    drop(listener);
    url
}

// ---------------------------------------------------------------------------
// AC1: the config read
// ---------------------------------------------------------------------------

#[test]
fn ac1_a_config_with_service_repo_dir_gives_that_path() {
    let dir = temp_dir("ac1-set");
    let path = write_config(
        &dir,
        &format!(
            r#"{{ "anthropic_api_key": "{API_KEY}", "service": {{ "repo_dir": "C:\\Projects\\coriven" }} }}"#
        ),
    );
    assert_eq!(
        service::read_repo_dir(&path),
        Ok(PathBuf::from("C:\\Projects\\coriven"))
    );
}

#[test]
fn ac1_a_config_without_the_key_or_no_file_gives_not_configured() {
    let dir = temp_dir("ac1-missing");

    let no_service = write_config(&dir, &format!(r#"{{ "anthropic_api_key": "{API_KEY}" }}"#));
    assert_eq!(service::read_repo_dir(&no_service), Err(ConfigError::NotConfigured));

    let no_repo_dir = write_config(&dir, r#"{ "service": {} }"#);
    assert_eq!(service::read_repo_dir(&no_repo_dir), Err(ConfigError::NotConfigured));

    let empty = write_config(&dir, r#"{ "service": { "repo_dir": "" } }"#);
    assert_eq!(service::read_repo_dir(&empty), Err(ConfigError::NotConfigured));

    let no_file = dir.join("absent").join("config.json");
    assert_eq!(service::read_repo_dir(&no_file), Err(ConfigError::NotConfigured));

    assert_eq!(
        ServiceStatus::from(&ConfigError::NotConfigured).label(),
        "Service: not configured"
    );
}

#[test]
fn ac1_a_file_holding_an_api_key_never_puts_it_in_an_error() {
    let dir = temp_dir("ac1-key");

    // Invalid JSON with the key in it.
    let broken = write_config(&dir, &format!(r#"{{ "anthropic_api_key": "{API_KEY}", "#));
    let error = service::read_repo_dir(&broken).unwrap_err();
    assert!(matches!(error, ConfigError::Invalid { .. }), "{error:?}");
    assert_no_key(&error);
    assert_eq!(ServiceStatus::from(&error).label(), "Service: not configured");

    // Valid JSON, repo_dir of the wrong type, the key beside it.
    let wrong_type = write_config(
        &dir,
        &format!(r#"{{ "anthropic_api_key": "{API_KEY}", "service": {{ "repo_dir": 42 }} }}"#),
    );
    let error = service::read_repo_dir(&wrong_type).unwrap_err();
    assert_no_key(&error);

    // The key where repo_dir should be an object.
    let key_as_service = write_config(&dir, &format!(r#"{{ "service": "{API_KEY}" }}"#));
    let error = service::read_repo_dir(&key_as_service).unwrap_err();
    assert_no_key(&error);
}

// ---------------------------------------------------------------------------
// AC2: the commands
// ---------------------------------------------------------------------------

#[test]
fn ac2_the_commands_are_npm_cmd_run_start_and_worker_in_repo_dir_on_windows() {
    let repo = PathBuf::from("C:\\Projects\\coriven");
    let commands = service::start_commands_for(&repo, true);
    let built: Vec<(String, Vec<String>, PathBuf)> = commands
        .into_iter()
        .map(|c| (c.program, c.args, c.cwd))
        .collect();
    let args = |s: &str| s.split(' ').map(String::from).collect::<Vec<_>>();
    assert_eq!(
        built,
        vec![
            ("npm.cmd".to_string(), args("run start -w apps/local"), repo.clone()),
            ("npm.cmd".to_string(), args("run worker -w apps/local"), repo.clone()),
        ]
    );

    let elsewhere = service::start_commands_for(&repo, false);
    assert!(elsewhere.iter().all(|c| c.program == "npm"));
}

#[cfg(windows)]
#[test]
fn ac2_start_commands_uses_npm_cmd_on_this_windows_host() {
    let commands = service::start_commands(Path::new("C:\\Projects\\coriven"));
    assert!(commands.iter().all(|c| c.program == "npm.cmd"));
}

// ---------------------------------------------------------------------------
// AC3: the start decision
// ---------------------------------------------------------------------------

#[test]
fn ac3_a_service_answering_health_means_start_nothing() {
    let url = health_listener();
    let repo = temp_dir("ac3-running");
    assert_eq!(
        block_on(service::decide_start(&url, &repo)),
        StartDecision::AlreadyRunning
    );
}

#[test]
fn ac3_nothing_listening_and_no_next_folder_means_not_built() {
    let repo = temp_dir("ac3-not-built");
    assert_eq!(
        block_on(service::decide_start(&nothing_listening(), &repo)),
        StartDecision::NotBuilt
    );
}

#[test]
fn ac3_nothing_listening_and_a_next_folder_means_start() {
    let repo = temp_dir("ac3-start");
    std::fs::create_dir_all(repo.join("apps").join("local").join(".next")).unwrap();
    assert_eq!(
        block_on(service::decide_start(&nothing_listening(), &repo)),
        StartDecision::Start
    );
}

#[test]
fn ac3_a_listener_answering_404_on_health_is_not_a_running_service() {
    // The listener answers 404 everywhere but /api/health; point it one path off.
    let url = format!("{}/elsewhere", health_listener());
    let repo = temp_dir("ac3-404");
    assert_eq!(
        block_on(service::decide_start(&url, &repo)),
        StartDecision::NotBuilt
    );
}

// ---------------------------------------------------------------------------
// AC4: the status labels
// ---------------------------------------------------------------------------

#[test]
fn ac4_each_status_has_its_menu_text() {
    assert_eq!(ServiceStatus::Running.label(), "Service: running");
    assert_eq!(ServiceStatus::Starting.label(), "Service: starting");
    assert_eq!(ServiceStatus::NotConfigured.label(), "Service: not configured");
    assert_eq!(
        ServiceStatus::NotBuilt.label(),
        "Service: not built \u{2014} run npm run build -w apps/local"
    );
    assert_eq!(ServiceStatus::Stopped.label(), "Service: stopped (see log)");
}

#[test]
fn ac4_each_start_decision_gives_its_status() {
    assert_eq!(
        ServiceStatus::from(StartDecision::AlreadyRunning),
        ServiceStatus::Running
    );
    assert_eq!(ServiceStatus::from(StartDecision::NotBuilt), ServiceStatus::NotBuilt);
    assert_eq!(ServiceStatus::from(StartDecision::Start), ServiceStatus::Starting);
}

// ---------------------------------------------------------------------------
// AC5: a started process exits
// ---------------------------------------------------------------------------

#[test]
fn ac5_a_started_process_exiting_stops_the_service_and_nothing_restarts_it() {
    for from in [ServiceStatus::Starting, ServiceStatus::Running] {
        let after = service::transition(from, ServiceEvent::ProcessExited);
        assert_eq!(after, ServiceStatus::Stopped);
        assert_eq!(after.label(), "Service: stopped (see log)");
        // The watch ends: no further step runs, so nothing starts it again.
        assert!(!service::keeps_watching(after));
    }
    // Stopped stays stopped whatever the health check says next.
    for event in [
        ServiceEvent::HealthOk,
        ServiceEvent::HealthFailed,
        ServiceEvent::ProcessExited,
    ] {
        assert_eq!(
            service::transition(ServiceStatus::Stopped, event),
            ServiceStatus::Stopped
        );
    }
}

// ---------------------------------------------------------------------------
// Spawning in the Job Object (Windows): cmd.exe and ping stand in for npm
// ---------------------------------------------------------------------------

#[cfg(windows)]
fn spec(args: &str, cwd: &Path) -> service::CommandSpec {
    service::CommandSpec {
        program: "cmd.exe".to_string(),
        args: args.split(' ').map(String::from).collect(),
        cwd: cwd.to_path_buf(),
    }
}

#[cfg(windows)]
#[test]
fn a_spawned_process_is_resumed_from_suspension_and_its_output_reaches_the_log() {
    let dir = temp_dir("spawn-exit");
    let log = dir.join("logs").join(service::LOG_FILE);
    std::fs::create_dir_all(log.parent().unwrap()).unwrap();
    std::fs::write(&log, "the last run's output").unwrap();

    let mut processes =
        service::spawn_processes(&[spec("/c echo started-in-job", &dir)], &log).unwrap();

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
    let exited = loop {
        if let Some(what) = processes.exited() {
            break what;
        }
        assert!(std::time::Instant::now() < deadline, "the process never ran");
        std::thread::sleep(std::time::Duration::from_millis(50));
    };
    assert!(exited.contains("exit code: 0"), "{exited}");

    let written = std::fs::read_to_string(&log).unwrap();
    assert!(written.contains("started-in-job"), "{written}");
    assert!(!written.contains("the last run's output"), "{written}");
}

#[cfg(windows)]
#[test]
fn stop_ends_a_running_started_process() {
    let dir = temp_dir("spawn-stop");
    let log = dir.join(service::LOG_FILE);
    let mut processes =
        service::spawn_processes(&[spec("/c ping -n 30 127.0.0.1", &dir)], &log).unwrap();

    std::thread::sleep(std::time::Duration::from_millis(300));
    assert_eq!(processes.exited(), None, "still running before stop");

    processes.stop();
    assert!(processes.exited().is_some(), "ended by stop");
}

#[test]
fn ac5_starting_becomes_running_when_health_answers() {
    assert_eq!(
        service::transition(ServiceStatus::Starting, ServiceEvent::HealthOk),
        ServiceStatus::Running
    );
    assert_eq!(
        service::transition(ServiceStatus::Starting, ServiceEvent::HealthFailed),
        ServiceStatus::Starting
    );
    assert!(service::keeps_watching(ServiceStatus::Starting));
    assert!(service::keeps_watching(ServiceStatus::Running));
}
