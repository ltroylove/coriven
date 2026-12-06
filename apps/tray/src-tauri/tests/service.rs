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

/// An open handle to a process, so its exit can be awaited without a PID being reused.
#[cfg(windows)]
struct ProcessHandle(windows_sys::Win32::Foundation::HANDLE);

#[cfg(windows)]
impl ProcessHandle {
    /// Whether the process has exited within `ms` milliseconds.
    fn exits_within(&self, ms: u32) -> bool {
        use windows_sys::Win32::{Foundation::WAIT_OBJECT_0, System::Threading::WaitForSingleObject};
        // SAFETY: the handle is open until this value is dropped.
        unsafe { WaitForSingleObject(self.0, ms) == WAIT_OBJECT_0 }
    }
}

#[cfg(windows)]
impl Drop for ProcessHandle {
    fn drop(&mut self) {
        // SAFETY: the handle is owned by this value and closed once.
        unsafe { windows_sys::Win32::Foundation::CloseHandle(self.0) };
    }
}

/// A handle to the `ping.exe` that the process `parent` started: the grandchild of the
/// tray, which only the Job Object can end. Waits up to 15 seconds for it to appear.
#[cfg(windows)]
fn grandchild_ping(parent: u32) -> ProcessHandle {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, INVALID_HANDLE_VALUE},
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
                TH32CS_SNAPPROCESS,
            },
            Threading::{OpenProcess, PROCESS_SYNCHRONIZE},
        },
    };

    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
    loop {
        let mut found = None;
        // SAFETY: a process snapshot of the whole system, closed below; `entry` is sized.
        unsafe {
            let snapshot = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            assert!(snapshot != INVALID_HANDLE_VALUE, "no process snapshot");
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(snapshot, &mut entry) != 0;
            while more {
                let len = entry.szExeFile.iter().position(|&c| c == 0).unwrap_or(0);
                let exe = String::from_utf16_lossy(&entry.szExeFile[..len]);
                if entry.th32ParentProcessID == parent && exe.eq_ignore_ascii_case("ping.exe") {
                    found = Some(entry.th32ProcessID);
                    break;
                }
                more = Process32NextW(snapshot, &mut entry) != 0;
            }
            CloseHandle(snapshot);
        }
        if let Some(pid) = found {
            // SAFETY: opening a process by PID for SYNCHRONIZE only; checked for null.
            let handle = unsafe { OpenProcess(PROCESS_SYNCHRONIZE, 0, pid) };
            assert!(!handle.is_null(), "the grandchild could not be opened");
            return ProcessHandle(handle);
        }
        assert!(std::time::Instant::now() < deadline, "the grandchild never started");
        std::thread::sleep(std::time::Duration::from_millis(50));
    }
}

#[cfg(windows)]
#[test]
fn stop_ends_a_started_process_and_the_process_it_started() {
    let dir = temp_dir("spawn-stop");
    let log = dir.join(service::LOG_FILE);
    let mut processes =
        service::spawn_processes(&[spec("/c ping -n 30 127.0.0.1", &dir)], &log).unwrap();
    let grandchild = grandchild_ping(processes.pids()[0]);

    assert_eq!(processes.exited(), None, "still running before stop");
    assert!(!grandchild.exits_within(0), "the grandchild runs before stop");

    processes.stop();
    assert!(processes.exited().is_some(), "the child ended by stop");
    assert!(grandchild.exits_within(5_000), "the grandchild ended by stop");
}

#[cfg(windows)]
#[test]
fn dropping_the_started_processes_ends_the_process_they_started() {
    let dir = temp_dir("spawn-drop");
    let log = dir.join(service::LOG_FILE);
    let processes =
        service::spawn_processes(&[spec("/c ping -n 30 127.0.0.1", &dir)], &log).unwrap();
    let grandchild = grandchild_ping(processes.pids()[0]);
    assert!(!grandchild.exits_within(0), "the grandchild runs before the drop");

    drop(processes);
    assert!(grandchild.exits_within(5_000), "the grandchild ended by the drop");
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

// ---------------------------------------------------------------------------
// The health check keeps the status current after start-up
// ---------------------------------------------------------------------------

#[test]
fn running_becomes_not_answering_when_health_fails_and_running_again_when_it_answers() {
    let after = service::transition(ServiceStatus::Running, ServiceEvent::HealthFailed);
    assert_eq!(after, ServiceStatus::NotAnswering);
    assert_eq!(after.label(), "Service: not answering");
    assert!(service::keeps_watching(after));

    assert_eq!(
        service::transition(ServiceStatus::NotAnswering, ServiceEvent::HealthFailed),
        ServiceStatus::NotAnswering
    );
    assert_eq!(
        service::transition(ServiceStatus::NotAnswering, ServiceEvent::HealthOk),
        ServiceStatus::Running
    );
    assert_eq!(
        service::transition(ServiceStatus::Running, ServiceEvent::HealthOk),
        ServiceStatus::Running
    );
    // A started process exiting still stops it, from any watched status.
    assert_eq!(
        service::transition(ServiceStatus::NotAnswering, ServiceEvent::ProcessExited),
        ServiceStatus::Stopped
    );
}

/// A local listener that answers 200 to the first `GET /api/health`, then closes.
fn health_listener_answering_once() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    std::thread::spawn(move || {
        if let Ok((mut stream, _)) = listener.accept() {
            let mut buf = [0u8; 2048];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(
                b"HTTP/1.1 200 OK\r\nContent-Length: 11\r\nConnection: close\r\n\r\n{\"ok\":true}",
            );
        }
        drop(listener);
    });
    url
}

#[test]
fn a_service_found_running_that_stops_answering_leaves_running() {
    let dir = temp_dir("watch-already-running");
    let repo = dir.join("repo");
    std::fs::create_dir_all(&repo).unwrap();
    let config = write_config(
        &dir,
        &serde_json::json!({ "service": { "repo_dir": repo } }).to_string(),
    );
    let url = health_listener_answering_once();

    let seen = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let record = seen.clone();
    let state = std::sync::Arc::new(service::ServiceState::new());
    let watched = state.clone();

    block_on(async move {
        let task = tokio::spawn(service::start(
            watched,
            url,
            Some(config),
            dir.join(service::LOG_FILE),
            move |status| record.lock().unwrap().push(status),
        ));
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while !seen.lock().unwrap().contains(&ServiceStatus::NotAnswering) {
            assert!(std::time::Instant::now() < deadline, "{:?}", seen.lock().unwrap());
            tokio::time::sleep(std::time::Duration::from_millis(100)).await;
        }
        task.abort();
        assert_eq!(
            *seen.lock().unwrap(),
            vec![ServiceStatus::Running, ServiceStatus::NotAnswering]
        );
    });
    assert_eq!(state.status(), ServiceStatus::NotAnswering);
}
