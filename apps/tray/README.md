# Coriven Tray App

A Tauri v2 thin-shell desktop tray application for Coriven. Runs as a background tray icon — no primary window. It talks to the local service, `apps/local` (ADR-017), with a `cvn_` token, and all business logic lives there.

**Thin-shell constraint (ADR-003, §13.2):** This app contains no database client, no recurrence math, and no business logic. Any addition that violates this is a review-gate failure.

---

## Connecting the tray to the local service

1. Start the local service. With `service.repo_dir` set (below), the tray starts it itself; otherwise run `npm run start -w apps/local` (the daily instance, `http://127.0.0.1:3202`).
2. Make a token for the tray:

   ```bash
   npm run token:create -w apps/local -- tray
   ```

   It prints a `cvn_…` token once.
3. Left-click the tray icon (or choose **Token…** in its menu), paste the token and choose **Save token**.
   - The token is kept in the OS secure store (Windows Credential Manager), never in a file.
   - The tray loads it again at startup, so polling resumes after a restart without opening the window.
   - **Forget token** removes it from the secure store and stops polling.
4. The window's status line says **Token set**, **No token**, or **Token refused — paste a new token**. A refused token (a 401 from the service, e.g. after `token:revoke`) pauses polling until a new token is saved.

### `apiBaseUrl`

The tray polls `http://127.0.0.1:3202` by default. To point it elsewhere — `npm run dev -w apps/local` on `http://127.0.0.1:3201`, say — copy `dist/config.example.js` to `dist/config.js` (gitignored) and set `apiBaseUrl`. The tray's CSP allows only `127.0.0.1:3202` and `127.0.0.1:3201`. The `CORIVEN_WEB_URL` environment variable also overrides the default at launch.

---

## Starting the service and the worker

The tray starts Coriven, so its **Start with Windows** autostart brings up the whole app (`src-tauri/src/service.rs`).

**One-time operator step:** build the app, then tell the tray where the coriven checkout is.

1. In the checkout: `npm run build -w apps/local`.
2. In Coriven's `config.json` (`%APPDATA%\coriven\config.json` on Windows, the file the CLI and the service read), add:

   ```json
   { "service": { "repo_dir": "C:\\path\\to\\coriven" } }
   ```

   The tray reads only `service.repo_dir`; it never logs any other key in the file, and an unreadable file is reported by its path only.

At start the tray:

- reads `service.repo_dir`. Without it, it starts nothing and says it is not configured;
- checks `GET <base URL>/api/health` with a 2-second timeout. If the service answers (a dev session, say), it starts nothing;
- otherwise, without `<repo_dir>/apps/local/.next` it starts nothing and says the app is not built;
- otherwise it starts `npm run start -w apps/local` (the service, on 3202) and `npm run worker -w apps/local` (the worker) in `repo_dir`, with no console window. On Windows both are in one Job Object with kill-on-close, so they and their `node` children end when the tray quits or crashes.

Their output goes to `service.log` in the tray's own app-data folder (`%APPDATA%\app.coriven.tray\`), replaced at each start. If one of them exits, the tray says so and does not restart it; quit and start the tray again once `service.log` shows what went wrong. Every 3 seconds the tray checks `/api/health` again, whether it started the service or found it running, so the status follows it.

The menu's first item shows the status:

| Item | Meaning |
|------|---------|
| Service: starting | Started; waiting for `/api/health` to answer |
| Service: running | `/api/health` answers |
| Service: not answering | It was running, and `/api/health` no longer answers; it turns running again when it does |
| Service: not configured | No `service.repo_dir` in `config.json` |
| Service: not built — run npm run build -w apps/local | `apps/local/.next` is missing |
| Service: stopped (see log) | A process the tray started has exited, or could not be started |

---

## Prerequisites

- **Rust toolchain:** 1.77.2 or later (installed as `x86_64-pc-windows-msvc`)
  - Install: https://rustup.rs
  - On this machine Rust is installed but NOT on the shell PATH. Use full paths:
    - `~/.cargo/bin/cargo` (Git Bash) or `$HOME\.cargo\bin\cargo` (PowerShell)
  - Verify: `~/.cargo/bin/rustc --version` → `rustc 1.77.2` or later
- **Node.js / npm:** Already on PATH (used for the Tauri CLI wrapper)
- **WebView2 Runtime (Windows):** Pre-installed on Windows 10 1803+ and Windows 11
- **MSVC Build Tools:** Required by the `x86_64-pc-windows-msvc` Rust target
  - Install via Visual Studio Installer → "Desktop development with C++"

---

## Development

```bash
# From the repo root — install all npm dependencies (includes @tauri-apps/cli)
npm install

# Start the tray app in dev mode (Rust hot-recompile, webview dev server)
npm run tray:dev
# OR from apps/tray directly:
cd apps/tray && npx tauri dev
```

> Note: `tauri dev` triggers a Rust rebuild on first run. Subsequent rebuilds are incremental.
> If cargo is not on PATH, the Tauri CLI finds it automatically via `~/.cargo/bin/cargo`.

### Base URL (dev)

By default the tray polls, and **Open App** opens, `http://127.0.0.1:3202`.
To point it at the dev server for one launch:

```bash
CORIVEN_WEB_URL=http://127.0.0.1:3201 npm run tray:dev
```

Saving a token sets the base URL to `dist/config.js`'s `apiBaseUrl`, or `http://127.0.0.1:3202` without one, and saves it beside the token (`service-url.txt` in the tray's app-data folder). At launch the tray polls `CORIVEN_WEB_URL` when it is set, else that saved URL, else `http://127.0.0.1:3202`.

### Tests

```bash
cargo test --manifest-path apps/tray/src-tauri/Cargo.toml
```

The root `npm test` does not run it. `src-tauri/tests/local_service.rs` checks the requests sent to the local service and the token states; `src-tauri/tests/service.rs` checks the config read, the start commands, the start decision against a local listener, the status texts, the health watch of a service found running, and (on Windows) starting and stopping a stand-in process in the Job Object, with the process it starts; `scripts/local/tray-local.test.mjs` (run by the root `npm test`) checks the webview, the CSP and the config.

---

## Building (unsigned Windows executable)

```bash
# From the repo root
npm run tray:build
# OR build the Rust binary directly (debug):
cd apps/tray/src-tauri && ~/.cargo/bin/cargo build
# Release binary:
cd apps/tray/src-tauri && ~/.cargo/bin/cargo build --release
```

The debug binary lands at:
```
apps/tray/src-tauri/target/debug/coriven-tray.exe
```

The release binary (smaller, optimized) lands at:
```
apps/tray/src-tauri/target/release/coriven-tray.exe
```

`npm run tray:build` (via `tauri build`) produces a full Windows installer (NSIS/MSI) under `apps/tray/src-tauri/target/release/bundle/`.

---

## Running the unsigned binary

1. Navigate to `apps/tray/src-tauri/target/debug/` (or `release/`)
2. Double-click `coriven-tray.exe`

### SmartScreen warning (expected for unsigned builds)

Windows Defender SmartScreen will show a warning: **"Windows protected your PC"**.
This is expected for unsigned executables during the validation phase (signing is deferred to Epic 8 / Productization).

**To dismiss (one-time):**
1. Click **"More info"**
2. Click **"Run anyway"**

This dismissal is per-machine and per-binary hash; it resets when the binary changes.

> Signing infrastructure (code-signing certificate, notarization for Mac) is out of scope until Epic 8. See ADR-014.

---

## Tray behavior

| Action | Result |
|--------|--------|
| App launches | Tray icon appears; no window opens; no taskbar entry; a stored token is loaded and polling starts; the service and the worker start unless the service already answers (see "Starting the service and the worker") |
| **Service: …** (disabled) | The service status: running, starting, not answering, not configured, not built, or stopped (see log) |
| Every 5 minutes | `GET /api/tasks/due` with `Authorization: Bearer <token>`; a due reminder fires a toast |
| Left-click tray icon, or **Token…** | The token window: save or forget the token, the token state, the autostart toggle |
| **Open App** | Default browser opens at the base URL |
| **Due reminders…** | The snooze/dismiss picker for the first due reminder |
| **Snooze All (1h)** | `POST /api/tasks/<reminder id>/snooze` with `{ "minutes": 60 }` for each due reminder |
| **Toggle Autostart** | Turns start-on-login on or off |
| **Quit** | The service and worker processes the tray started stop (only those; a service it found already running is left alone); app exits cleanly; tray icon disappears; no orphan process |

Dismiss stays local to the tray. The briefing, approval and pattern pollers (`briefing.rs`, `approvals.rs`, `patterns.rs`) are in the tree but not started: the local service has no such routes yet.

---

## Icons

The `src-tauri/icons/` directory contains **placeholder icons** generated by `gen_icons.py` (a teal circle with a 'C' arc). Replace with the final Coriven brand assets before release or at the end of Epic 6.

Required icon files:
- `icon.png` (512×512, main icon)
- `128x128.png`
- `128x128@2x.png` (256×256 for HiDPI)
- `32x32.png` (used as tray icon in debug builds)
- `icon.ico` (Windows ICO, multi-size: 16/32/48/256)

To regenerate placeholders: `python3 apps/tray/gen_icons.py` (requires Pillow).

---

## Not built yet

| Feature | Where |
|---------|-------|
| Briefings, approvals and patterns on the local service | later; their pollers are not started |
| Mac packaging | Epic 8 |
| Code signing + SmartScreen trust | Epic 8 |

---

## Related docs

- Wave spec: `Docs/archive/2026-12-02-consolidation/implementation/iterations/completed/wave-6.1.1-tauri-shell-tray.md`
- ADR-014: `Docs/architecture/decisions/ADR-014-tauri-tray-windows-first.md`
- ADR-017: the local-first app the tray talks to
- ADR-003: `Docs/architecture/_main/04-Architecture.md`
- Blueprint §13: `Docs/archive/2026-12-02-consolidation/planning/2026-06-24-coriven-master-blueprint.md`
