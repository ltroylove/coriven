// B-1: the tray starts the local service and the worker (ADR-017).
//
// THIN-SHELL CONSTRAINT (ADR-003): this module starts and stops two `npm`
// processes in the coriven checkout and reports whether the service answers.
// It holds no business logic, reads only `service.repo_dir` from the config
// file, and never logs or returns any other value from it.
//
// Each step is a plain function taking its inputs as parameters, so the tests
// pass temp folders and a local listener and never touch `%APPDATA%`.

use std::{
    fs::{File, OpenOptions},
    io,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{Arc, Mutex},
    time::Duration,
};

/// How long `GET /api/health` may take before the service counts as not answering.
pub const HEALTH_TIMEOUT: Duration = Duration::from_secs(2);

/// How often the watch checks the health and, when the tray started them, the processes.
pub const WATCH_INTERVAL: Duration = Duration::from_secs(3);

/// The started processes' output, in the tray's own app-data folder, replaced at each start.
pub const LOG_FILE: &str = "service.log";

// ---------------------------------------------------------------------------
// The config
// ---------------------------------------------------------------------------

/// Coriven's `config.json`, by the same rule as `apps/local/src/server/config-file.ts`'s
/// `configPath` and `packages/cli/src/config.ts`: `CORIVEN_CONFIG_PATH` when set, else
/// `%APPDATA%\coriven\config.json` on Windows, else `$XDG_CONFIG_HOME/coriven/config.json`
/// or `~/.config/coriven/config.json`. `None` when the folder variable is not set.
pub fn config_path() -> Option<PathBuf> {
    let var = |name: &str| std::env::var(name).ok().filter(|v| !v.is_empty());
    if let Some(path) = var("CORIVEN_CONFIG_PATH") {
        return Some(PathBuf::from(path));
    }
    if cfg!(windows) {
        return var("APPDATA").map(|d| PathBuf::from(d).join("coriven").join("config.json"));
    }
    if let Some(xdg) = var("XDG_CONFIG_HOME") {
        return Some(PathBuf::from(xdg).join("coriven").join("config.json"));
    }
    var("HOME").map(|h| PathBuf::from(h).join(".config").join("coriven").join("config.json"))
}

/// Why there is no `repo_dir`. Neither variant carries anything read from the file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ConfigError {
    /// No file, no `service.repo_dir`, or it is not a non-empty string.
    NotConfigured,
    /// The file could not be read, or is not valid JSON. Names the file only.
    Invalid { path: PathBuf },
}

impl std::fmt::Display for ConfigError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ConfigError::NotConfigured => write!(f, "service.repo_dir is not set"),
            ConfigError::Invalid { path } => {
                write!(f, "{} could not be read as JSON; fix or remove it", path.display())
            }
        }
    }
}

/// `service.repo_dir` from the config file at `path`. The file is parsed into a generic
/// value and walked by hand, and the parser's error is dropped, so no value from the
/// file (an API key, say) can reach the error or a log line.
pub fn read_repo_dir(path: &Path) -> Result<PathBuf, ConfigError> {
    let bytes = match std::fs::read(path) {
        Ok(bytes) => bytes,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Err(ConfigError::NotConfigured),
        Err(_) => return Err(ConfigError::Invalid { path: path.to_path_buf() }),
    };
    let value: serde_json::Value = serde_json::from_slice(&bytes)
        .map_err(|_| ConfigError::Invalid { path: path.to_path_buf() })?;
    match value.get("service").and_then(|s| s.get("repo_dir")).and_then(|r| r.as_str()) {
        Some(dir) if !dir.trim().is_empty() => Ok(PathBuf::from(dir)),
        _ => Err(ConfigError::NotConfigured),
    }
}

// ---------------------------------------------------------------------------
// The commands
// ---------------------------------------------------------------------------

/// One process to start: a program, its arguments and its working directory.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CommandSpec {
    pub program: String,
    pub args: Vec<String>,
    pub cwd: PathBuf,
}

/// The service (`npm run start -w apps/local`, on 3202) and the worker
/// (`npm run worker -w apps/local`), in `repo_dir`. `npm.cmd` when `windows`.
pub fn start_commands_for(repo_dir: &Path, windows: bool) -> Vec<CommandSpec> {
    let program = if windows { "npm.cmd" } else { "npm" };
    ["start", "worker"]
        .into_iter()
        .map(|script| CommandSpec {
            program: program.to_string(),
            args: ["run", script, "-w", "apps/local"].map(String::from).to_vec(),
            cwd: repo_dir.to_path_buf(),
        })
        .collect()
}

/// `start_commands_for` on this host.
pub fn start_commands(repo_dir: &Path) -> Vec<CommandSpec> {
    start_commands_for(repo_dir, cfg!(windows))
}

// ---------------------------------------------------------------------------
// The decision
// ---------------------------------------------------------------------------

/// What the tray does at start.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartDecision {
    /// The service already answers (a dev session, say): start nothing.
    AlreadyRunning,
    /// `apps/local/.next` is missing: start nothing.
    NotBuilt,
    /// Start the service and the worker.
    Start,
}

/// Whether `GET <base_url>/api/health` answers with a success within `HEALTH_TIMEOUT`.
pub async fn health_ok(base_url: &str) -> bool {
    let client = match reqwest::Client::builder().timeout(HEALTH_TIMEOUT).build() {
        Ok(client) => client,
        Err(_) => return false,
    };
    let url = format!("{}/api/health", base_url.trim_end_matches('/'));
    matches!(client.get(url).send().await, Ok(r) if r.status().is_success())
}

/// AlreadyRunning when the service answers its health check; otherwise NotBuilt when
/// `<repo_dir>/apps/local/.next` is missing; otherwise Start.
pub async fn decide_start(base_url: &str, repo_dir: &Path) -> StartDecision {
    if health_ok(base_url).await {
        StartDecision::AlreadyRunning
    } else if !repo_dir.join("apps").join("local").join(".next").is_dir() {
        StartDecision::NotBuilt
    } else {
        StartDecision::Start
    }
}

// ---------------------------------------------------------------------------
// The statuses
// ---------------------------------------------------------------------------

/// The tray menu's "Service: …" item.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceStatus {
    Running,
    Starting,
    /// It was running, and `/api/health` no longer answers.
    NotAnswering,
    NotConfigured,
    NotBuilt,
    Stopped,
}

impl ServiceStatus {
    /// The menu text.
    pub fn label(&self) -> &'static str {
        match self {
            ServiceStatus::Running => "Service: running",
            ServiceStatus::Starting => "Service: starting",
            ServiceStatus::NotAnswering => "Service: not answering",
            ServiceStatus::NotConfigured => "Service: not configured",
            ServiceStatus::NotBuilt => "Service: not built \u{2014} run npm run build -w apps/local",
            ServiceStatus::Stopped => "Service: stopped (see log)",
        }
    }
}

impl From<StartDecision> for ServiceStatus {
    fn from(decision: StartDecision) -> Self {
        match decision {
            StartDecision::AlreadyRunning => ServiceStatus::Running,
            StartDecision::NotBuilt => ServiceStatus::NotBuilt,
            StartDecision::Start => ServiceStatus::Starting,
        }
    }
}

impl From<&ConfigError> for ServiceStatus {
    fn from(_: &ConfigError) -> Self {
        ServiceStatus::NotConfigured
    }
}

/// What the watch saw.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ServiceEvent {
    HealthOk,
    HealthFailed,
    /// A process the tray started has exited.
    ProcessExited,
}

/// The status after `event`. The health check moves Starting and NotAnswering to Running,
/// and Running to NotAnswering; a started process exiting stops the service, and Stopped
/// stays Stopped. Nothing here, or anywhere in this module, starts a process again.
pub fn transition(current: ServiceStatus, event: ServiceEvent) -> ServiceStatus {
    use ServiceStatus::{NotAnswering, Running, Starting, Stopped};
    match (current, event) {
        (Starting | Running | NotAnswering, ServiceEvent::ProcessExited) => Stopped,
        (Starting | NotAnswering, ServiceEvent::HealthOk) => Running,
        (Running, ServiceEvent::HealthFailed) => NotAnswering,
        (status, _) => status,
    }
}

/// Whether the watch goes on: while the service is starting, running or not answering.
pub fn keeps_watching(status: ServiceStatus) -> bool {
    matches!(
        status,
        ServiceStatus::Starting | ServiceStatus::Running | ServiceStatus::NotAnswering
    )
}

// ---------------------------------------------------------------------------
// Spawning
// ---------------------------------------------------------------------------

/// The processes the tray started. On Windows they are in one Job Object with
/// kill-on-close, so they and every process they start end when it is closed: at
/// `stop`, or when the tray exits or crashes and Windows closes its handles.
pub struct ServiceProcesses {
    children: Vec<(String, Child)>,
    #[cfg(windows)]
    job: Option<job::Job>,
}

/// Start each of `specs` with no console window, stdin closed, and stdout and stderr
/// going to `log_path`, which is replaced. On Windows each is started suspended,
/// assigned to the job, then resumed, so not even its first child escapes the job.
pub fn spawn_processes(specs: &[CommandSpec], log_path: &Path) -> io::Result<ServiceProcesses> {
    if let Some(parent) = log_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    File::create(log_path)?; // truncate
    let log = OpenOptions::new().append(true).open(log_path)?;

    // Built before the first spawn, so an error part-way drops it and ends what started.
    let mut processes = ServiceProcesses {
        children: Vec::new(),
        #[cfg(windows)]
        job: Some(job::Job::kill_on_close()?),
    };

    for spec in specs {
        let mut command = Command::new(&spec.program);
        command
            .args(&spec.args)
            .current_dir(&spec.cwd)
            .stdin(Stdio::null())
            .stdout(log.try_clone()?)
            .stderr(log.try_clone()?);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            use windows_sys::Win32::System::Threading::{CREATE_NO_WINDOW, CREATE_SUSPENDED};
            command.creation_flags(CREATE_NO_WINDOW | CREATE_SUSPENDED);
        }
        let mut child = command.spawn()?;
        #[cfg(windows)]
        {
            let placed = match &processes.job {
                Some(job) => job.assign(&child).and_then(|_| job::resume(child.id())),
                None => Ok(()),
            };
            if let Err(e) = placed {
                let _ = child.kill();
                let _ = child.wait();
                return Err(e);
            }
        }
        processes.children.push((describe(spec), child));
    }
    Ok(processes)
}

fn describe(spec: &CommandSpec) -> String {
    format!("{} {}", spec.program, spec.args.join(" "))
}

impl ServiceProcesses {
    /// The first started process found to have exited, described with its exit status.
    pub fn exited(&mut self) -> Option<String> {
        self.children.iter_mut().find_map(|(name, child)| match child.try_wait() {
            Ok(Some(status)) => Some(format!("{name} exited ({status})")),
            Ok(None) => None,
            Err(e) => Some(format!("{name} could not be checked ({e})")),
        })
    }

    /// The process IDs of the started processes, in start order.
    pub fn pids(&self) -> Vec<u32> {
        self.children.iter().map(|(_, child)| child.id()).collect()
    }

    /// End the started processes, and only those: close the job (Windows), then kill and
    /// reap each child.
    pub fn stop(&mut self) {
        #[cfg(windows)]
        drop(self.job.take());
        for (_, child) in self.children.iter_mut() {
            if let Ok(None) = child.try_wait() {
                let _ = child.kill();
            }
            let _ = child.wait();
        }
    }
}

impl Drop for ServiceProcesses {
    fn drop(&mut self) {
        self.stop();
    }
}

#[cfg(windows)]
mod job {
    use std::{io, os::windows::io::AsRawHandle, process::Child};

    use windows_sys::Win32::{
        Foundation::{CloseHandle, HANDLE, INVALID_HANDLE_VALUE},
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Thread32First, Thread32Next, TH32CS_SNAPTHREAD,
                THREADENTRY32,
            },
            JobObjects::{
                AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation,
                SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
                JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
            },
            Threading::{OpenThread, ResumeThread, THREAD_SUSPEND_RESUME},
        },
    };

    /// A Job Object created with `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`; dropping it closes
    /// the handle, which ends every process in the job.
    pub struct Job(HANDLE);

    // The handle is an owned kernel handle, usable from any thread.
    unsafe impl Send for Job {}
    unsafe impl Sync for Job {}

    impl Job {
        pub fn kill_on_close() -> io::Result<Self> {
            // SAFETY: null attributes and name create an unnamed job with default security.
            let handle = unsafe { CreateJobObjectW(std::ptr::null(), std::ptr::null()) };
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = Job(handle);
            // SAFETY: an all-zero JOBOBJECT_EXTENDED_LIMIT_INFORMATION is a valid value.
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = unsafe { std::mem::zeroed() };
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            // SAFETY: `info` lives across the call and its size is passed with it.
            let ok = unsafe {
                SetInformationJobObject(
                    job.0,
                    JobObjectExtendedLimitInformation,
                    &info as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION as *const core::ffi::c_void,
                    std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                )
            };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(job)
        }

        pub fn assign(&self, child: &Child) -> io::Result<()> {
            // SAFETY: both handles are open for the duration of the call.
            let ok = unsafe { AssignProcessToJobObject(self.0, child.as_raw_handle() as HANDLE) };
            if ok == 0 {
                return Err(io::Error::last_os_error());
            }
            Ok(())
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            // SAFETY: the handle is owned by this value and closed once.
            unsafe { CloseHandle(self.0) };
        }
    }

    /// Resume the threads of process `pid`, started with `CREATE_SUSPENDED`.
    pub fn resume(pid: u32) -> io::Result<()> {
        // SAFETY: a thread snapshot of the whole system; closed below.
        let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
        if snapshot == INVALID_HANDLE_VALUE {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: an all-zero THREADENTRY32 with its size set is what Thread32First expects.
        let mut entry: THREADENTRY32 = unsafe { std::mem::zeroed() };
        entry.dwSize = std::mem::size_of::<THREADENTRY32>() as u32;
        let mut resumed = 0;
        // SAFETY: `snapshot` is open and `entry` is a valid, sized THREADENTRY32.
        let mut more = unsafe { Thread32First(snapshot, &mut entry) } != 0;
        while more {
            if entry.th32OwnerProcessID == pid {
                // SAFETY: the thread handle is checked and closed in this block.
                unsafe {
                    let thread = OpenThread(THREAD_SUSPEND_RESUME, 0, entry.th32ThreadID);
                    if !thread.is_null() {
                        if ResumeThread(thread) != u32::MAX {
                            resumed += 1;
                        }
                        CloseHandle(thread);
                    }
                }
            }
            // SAFETY: as for Thread32First.
            more = unsafe { Thread32Next(snapshot, &mut entry) } != 0;
        }
        // SAFETY: the snapshot handle is closed once.
        unsafe { CloseHandle(snapshot) };
        if resumed == 0 {
            return Err(io::Error::new(
                io::ErrorKind::Other,
                "the started process could not be resumed",
            ));
        }
        Ok(())
    }
}

// ---------------------------------------------------------------------------
// The tray's service step
// ---------------------------------------------------------------------------

/// What the tray holds for its lifetime: the processes it started, if any, and the status.
pub struct ServiceState {
    processes: Mutex<Option<ServiceProcesses>>,
    status: Mutex<ServiceStatus>,
}

impl Default for ServiceState {
    fn default() -> Self {
        Self::new()
    }
}

impl ServiceState {
    pub fn new() -> Self {
        ServiceState {
            processes: Mutex::new(None),
            status: Mutex::new(ServiceStatus::Starting),
        }
    }

    pub fn status(&self) -> ServiceStatus {
        self.status.lock().map(|s| *s).unwrap_or(ServiceStatus::Stopped)
    }

    /// Stop the processes the tray started, and only those. Called by Quit.
    pub fn stop(&self) {
        let taken = self.processes.lock().ok().and_then(|mut p| p.take());
        if let Some(mut processes) = taken {
            eprintln!("[coriven-tray] service: stopping the processes the tray started");
            processes.stop();
        }
    }

    fn set_status<F: Fn(ServiceStatus)>(&self, status: ServiceStatus, on_status: &F) {
        if let Ok(mut current) = self.status.lock() {
            *current = status;
        }
        on_status(status);
    }
}

/// The service step, run once at tray start: read `repo_dir`, decide, start the two
/// processes when the decision is Start, then watch: the started processes until one
/// exits, or, when the service was already running, its health. `on_status`
/// is called with every status (the tray sets its menu item's text with it).
pub async fn start<F>(
    state: Arc<ServiceState>,
    base_url: String,
    config: Option<PathBuf>,
    log_path: PathBuf,
    on_status: F,
) where
    F: Fn(ServiceStatus) + Send + Sync + 'static,
{
    let repo_dir = match config {
        None => {
            eprintln!("[coriven-tray] service: the config folder variable is not set");
            Err(ConfigError::NotConfigured)
        }
        Some(path) => read_repo_dir(&path),
    };
    let repo_dir = match repo_dir {
        Ok(dir) => dir,
        Err(e) => {
            eprintln!("[coriven-tray] service: not started: {e}");
            state.set_status(ServiceStatus::from(&e), &on_status);
            return;
        }
    };

    let decision = decide_start(&base_url, &repo_dir).await;
    eprintln!("[coriven-tray] service: start decision {decision:?}");
    state.set_status(ServiceStatus::from(decision), &on_status);
    match decision {
        StartDecision::NotBuilt => return,
        // Started elsewhere: watch its health only, so the menu leaves "running" if it stops.
        StartDecision::AlreadyRunning => return watch(&state, &base_url, false, &on_status).await,
        StartDecision::Start => {}
    }

    match spawn_processes(&start_commands(&repo_dir), &log_path) {
        Ok(processes) => {
            eprintln!("[coriven-tray] service: started; output in {}", log_path.display());
            if let Ok(mut slot) = state.processes.lock() {
                *slot = Some(processes);
            }
        }
        Err(e) => {
            eprintln!("[coriven-tray] service: could not start: {e}");
            state.set_status(ServiceStatus::Stopped, &on_status);
            return;
        }
    }

    watch(&state, &base_url, true, &on_status).await;
}

/// Watch the service every `WATCH_INTERVAL`. When the tray started the processes
/// (`started`), one of them exiting turns the status Stopped and ends the watch; nothing
/// restarts. Otherwise each check asks `/api/health`: Starting and NotAnswering turn
/// Running when it answers, and Running turns NotAnswering when it does not.
async fn watch<F: Fn(ServiceStatus)>(
    state: &ServiceState,
    base_url: &str,
    started: bool,
    on_status: &F,
) {
    loop {
        tokio::time::sleep(WATCH_INTERVAL).await;
        let exited = if started {
            let Ok(mut slot) = state.processes.lock() else { return };
            match slot.as_mut() {
                None => return, // stopped by Quit
                Some(processes) => processes.exited(),
            }
        } else {
            None
        };
        let current = state.status();
        let event = if let Some(what) = exited {
            eprintln!("[coriven-tray] service: {what}; see the log");
            ServiceEvent::ProcessExited
        } else if health_ok(base_url).await {
            ServiceEvent::HealthOk
        } else {
            ServiceEvent::HealthFailed
        };
        let next = transition(current, event);
        if next != current {
            state.set_status(next, on_status);
        }
        if !keeps_watching(next) {
            return;
        }
    }
}
