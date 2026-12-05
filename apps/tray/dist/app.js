// Coriven tray webview — main application script.
// SEC-1: Externalized from index.html to remove 'unsafe-inline' from script-src CSP.
//
// The tray talks to the local service (apps/local, ADR-017) with a `cvn_` token
// the operator pastes here. The token is kept in the OS secure store
// (secure_store / secure_load / secure_delete) and handed to the Rust shell
// (set_token / forget_token), which uses it for the poll loop and snoozes.
//
// This file IS committed to VCS (see dist/.gitignore — only config.js and vendor/
// are excluded). It is served from 'self' in the CSP, replacing 'unsafe-inline'.

// ── Tauri invoke bridge ────────────────────────────────────────────────
// Tauri v2 with withGlobalTauri: true injects window.__TAURI__
// The invoke function is at window.__TAURI__.core.invoke
function invoke(cmd, args) {
  return window.__TAURI__.core.invoke(cmd, args || {});
}

// ── The local service's base URL ──────────────────────────────────────
// From dist/config.js's apiBaseUrl when there is one; otherwise the daily
// instance. A missing config.js is not an error.
var DEFAULT_API_BASE_URL = 'http://127.0.0.1:3202';

function apiBaseUrl() {
  var config = window.CORIVEN_CONFIG;
  var url = config && typeof config.apiBaseUrl === 'string' ? config.apiBaseUrl.trim() : '';
  return url || DEFAULT_API_BASE_URL;
}

// ── Picker route ──────────────────────────────────────────────────────
//
// When this window was opened by `open_picker_window` in notify.rs, the
// URL is `index.html#/tray/picker?payload={encoded}`.
//
// The picker view is self-contained: it decodes the payload, renders three
// action buttons, calls `reminder_action` via invoke, then closes the window.
// No token, no config.js, and no network needed — the Rust side handles the
// token and offline queueing.
//
// Payload encoding: `{reminderId}|{effectiveFireTime}` percent-encoded.
// The `|` separator is encoded as `%7C`/`%7c`. This matches the Rust
// `percent_encode` / `percent_decode` functions in notify.rs exactly.

// Set to true if this window is the picker; suppresses the token screen below.
var IS_PICKER_ROUTE = false;

(function initPickerRoute() {
  var hash = window.location.hash; // e.g. "#/tray/picker?payload=rem-001%7C2026-07-04..."
  if (!hash.startsWith('#/tray/picker')) return; // not a picker window — fall through
  IS_PICKER_ROUTE = true;

  // Parse the payload query param out of the hash fragment.
  // The hash is "#/tray/picker?payload=..." so we split on '?'.
  var queryStr = hash.includes('?') ? hash.split('?')[1] : '';
  var params = new URLSearchParams(queryStr);
  var encodedPayload = params.get('payload') || '';

  // Decode the payload: percent-decode, then split on '|'.
  function percentDecode(str) {
    // Decode percent-encoded bytes; return null on malformed input.
    try {
      return decodeURIComponent(str.replace(/%([0-9a-fA-F]{2})/g, function(_, hex) {
        return String.fromCharCode(parseInt(hex, 16));
      }));
    } catch (_) {
      return null;
    }
  }

  var decoded = percentDecode(encodedPayload);
  var pipeIdx = decoded ? decoded.indexOf('|') : -1;
  var reminderId = decoded && pipeIdx > 0 ? decoded.slice(0, pipeIdx) : null;
  var effectiveFireTime = decoded && pipeIdx > 0 ? decoded.slice(pipeIdx + 1) : null;

  // Render the picker UI and hide all other panels.
  // Do this synchronously before DOMContentLoaded so there is no flash.
  document.addEventListener('DOMContentLoaded', function() {
    // Hide all other panels — this window is only the picker.
    ['loading-panel', 'token-panel'].forEach(function(id) {
      var el = document.getElementById(id);
      if (el) el.style.display = 'none';
    });

    var pickerPanel = document.getElementById('picker-panel');
    pickerPanel.style.display = 'block';

    var reminderIdEl = document.getElementById('picker-reminder-id');
    if (reminderId) {
      // Show the reminder id abbreviated for the user (not the raw fire time —
      // the Rust side already has full context; we show just the id for reference).
      reminderIdEl.textContent = 'Reminder: ' + reminderId;
    } else {
      reminderIdEl.textContent = 'Could not decode reminder identity.';
      // Disable action buttons if we cannot determine the reminder.
      ['btn-snooze-15', 'btn-snooze-60', 'btn-dismiss'].forEach(function(id) {
        var btn = document.getElementById(id);
        if (btn) btn.disabled = true;
      });
      document.getElementById('picker-msg').textContent = 'Invalid payload — please close this window.';
      return;
    }

    // Helper: close the picker window after an action.
    function closePicker() {
      try {
        window.__TAURI__.window.getCurrentWindow().close().catch(function() {});
      } catch (_) {}
    }

    // Helper: perform a reminder action.
    // action: ReminderAction serialised shape as defined in actions.rs:
    //   Snooze  → { kind: 'snooze',  reminder_id: string, minutes: number }
    //   Dismiss → { kind: 'dismiss', reminder_id: string, effective_fire_time: string }
    async function doAction(action) {
      var msg = document.getElementById('picker-msg');
      msg.style.color = '#999';
      msg.textContent = 'Working…';
      ['btn-snooze-15', 'btn-snooze-60', 'btn-dismiss'].forEach(function(id) {
        var btn = document.getElementById(id);
        if (btn) btn.disabled = true;
      });
      try {
        await invoke('reminder_action', { action: action });
        msg.style.color = '#4ade80';
        msg.textContent = 'Done! Closing…';
        setTimeout(closePicker, 600);
      } catch (e) {
        // The Rust side queues offline snoozes, so an error here is unexpected
        // (e.g., ActionState not registered). Show a message but don't crash.
        msg.style.color = '#f87171';
        msg.textContent = 'Error: ' + (e && e.message ? e.message : String(e)) + ' (queued for retry)';
        // Re-enable buttons so the user can retry.
        ['btn-snooze-15', 'btn-snooze-60', 'btn-dismiss'].forEach(function(id) {
          var btn = document.getElementById(id);
          if (btn) btn.disabled = false;
        });
      }
    }

    document.getElementById('btn-snooze-15').addEventListener('click', function() {
      doAction({ kind: 'snooze', reminder_id: reminderId, minutes: 15 });
    });

    document.getElementById('btn-snooze-60').addEventListener('click', function() {
      doAction({ kind: 'snooze', reminder_id: reminderId, minutes: 60 });
    });

    document.getElementById('btn-dismiss').addEventListener('click', function() {
      doAction({ kind: 'dismiss', reminder_id: reminderId, effective_fire_time: effectiveFireTime });
    });
  });

})();

// ── Token screen (skipped entirely for picker route) ──────────────────
if (!IS_PICKER_ROUTE) {

// ── UI helpers ────────────────────────────────────────────────────────
function show(id) { document.getElementById(id).style.display = 'block'; }
function hide(id) { document.getElementById(id).style.display = 'none'; }
function setError(msg) { document.getElementById('error-msg').textContent = msg || ''; }

var STATUS_TEXT = {
  token_set: 'Token set',
  no_token: 'No token',
  token_refused: 'Token refused — paste a new token',
};

function showStatus(status) {
  var line = document.getElementById('token-status');
  line.textContent = STATUS_TEXT[status] || 'No token';
  line.className = status === 'token_set' ? 'token-set' : status === 'token_refused' ? 'token-refused' : '';
}

// Read the state from the Rust shell. auth_status never returns the token.
async function refreshStatus() {
  try {
    var view = await invoke('auth_status');
    showStatus(view && view.status);
  } catch (e) {
    console.error('[coriven-tray] auth_status failed:', e && e.message ? e.message : e);
    showStatus('no_token');
  }
}

function showTokenPanel() {
  hide('loading-panel');
  show('token-panel');
  updateAutostartLabel();
}

// ── Autostart label / toggle ──────────────────────────────────────────
async function updateAutostartLabel() {
  try {
    var enabled = await invoke('plugin:autostart|is_enabled');
    var label = document.getElementById('autostart-label');
    label.textContent = enabled ? 'Autostart: On' : 'Autostart: Off';
    document.getElementById('btn-toggle-autostart').textContent = enabled ? 'Disable' : 'Enable';
  } catch (e) {
    document.getElementById('autostart-label').textContent = 'Autostart: unknown';
  }
}

document.getElementById('btn-toggle-autostart').addEventListener('click', async function() {
  try {
    var enabled = await invoke('plugin:autostart|is_enabled');
    if (enabled) {
      await invoke('plugin:autostart|disable');
    } else {
      await invoke('plugin:autostart|enable');
    }
    await updateAutostartLabel();
  } catch (e) {
    console.error('[coriven-tray] autostart toggle failed:', e.message || e);
  }
});

// ── Save / forget the token ───────────────────────────────────────────

// Save: keep the token in the OS secure store, then hand it to the Rust shell
// with the base URL. SECURITY: the token is never logged.
async function saveToken() {
  var input = document.getElementById('token');
  var token = input.value.trim();
  setError('');
  if (!token.startsWith('cvn_')) {
    setError('Paste a token starting with cvn_.');
    return;
  }
  var btn = document.getElementById('btn-save-token');
  btn.disabled = true;
  try {
    await invoke('secure_store', { value: token });
    await invoke('set_token', { token: token, apiBaseUrl: apiBaseUrl() });
    input.value = '';

    // Enable autostart the first time a token is saved.
    try {
      var isEnabled = await invoke('plugin:autostart|is_enabled');
      if (!isEnabled) await invoke('plugin:autostart|enable');
    } catch (e) {
      console.error('[coriven-tray] Failed to enable autostart:', e.message || e);
    }
    await updateAutostartLabel();
  } catch (e) {
    setError('Could not save the token — please try again.');
    console.error('[coriven-tray] save token failed:', e && e.message ? e.message : e);
  } finally {
    btn.disabled = false;
    await refreshStatus();
  }
}

// Forget: remove the token from the OS secure store and from the Rust shell.
async function forgetToken() {
  var btn = document.getElementById('btn-forget-token');
  btn.disabled = true;
  setError('');
  try {
    await invoke('secure_delete');
    await invoke('forget_token');
  } catch (e) {
    setError('Could not forget the token — please try again.');
    console.error('[coriven-tray] forget token failed:', e && e.message ? e.message : e);
  } finally {
    btn.disabled = false;
    await refreshStatus();
  }
}

// ── coriven://auth/token-refused ──────────────────────────────────────
// Rust emits this when the local service answers 401 (poll.rs, actions.rs).
// Polling is paused until a new token is saved.
(function setupTokenRefusedListener() {
  if (!window.__TAURI__ || !window.__TAURI__.event) {
    console.warn('[coriven-tray] Tauri event API not available — token-refused listener not attached');
    return;
  }
  window.__TAURI__.event.listen('coriven://auth/token-refused', function() {
    showStatus('token_refused');
  });
})();

// ── Wire up button events ─────────────────────────────────────────────
document.getElementById('btn-save-token').addEventListener('click', saveToken);

document.getElementById('token').addEventListener('keydown', function(e) {
  if (e.key === 'Enter') document.getElementById('btn-save-token').click();
});

document.getElementById('btn-forget-token').addEventListener('click', forgetToken);

document.getElementById('btn-close-window').addEventListener('click', function() {
  // Close the token window via Rust command — tray icon stays active.
  invoke('close_window').catch(function() {});
});

// ── Startup ───────────────────────────────────────────────────────────
// The Rust shell loads the stored token at startup; this only shows its state.
document.addEventListener('DOMContentLoaded', async function() {
  showTokenPanel();
  await refreshStatus();
});

} // end if (!IS_PICKER_ROUTE)
