// Coriven tray webview configuration template.
//
// Optional: copy this file to dist/config.js to point the tray at another
// instance of the local service. Without dist/config.js the tray uses the
// daily instance, http://127.0.0.1:3202. dist/config.js is gitignored.
//
// No token goes here: the token is pasted into the tray's window and kept in
// the OS secure store.

window.CORIVEN_CONFIG = {
  // The local service (apps/local): 3202 is the daily instance, 3201 `npm run dev`.
  apiBaseUrl: 'http://127.0.0.1:3202',
};
