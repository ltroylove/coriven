/**
 * The guards every request to `apps/local` passes (ADR-017). The service listens on `127.0.0.1`
 * only, and these checks stop the two ways another site could still reach it from a browser:
 *
 * - **Host**: DNS rebinding. A page on `evil.example` that rebinds its name to `127.0.0.1` still
 *   sends `Host: evil.example`, so only `127.0.0.1:<port>` and `localhost:<port>` are accepted.
 * - **Origin**: cross-origin calls. A request carrying any `Origin` but the service's own is refused.
 *   A request with no `Origin` passes: the CLI and the tray send none, and they carry a token.
 *
 * No response ever carries an `Access-Control-Allow-*` header, so there is no CORS.
 *
 * `port` is the port the service listens on. Next sets `process.env.PORT` to it once the server is
 * listening, under both `next dev` and `next start`. It never comes from the request, whose URL is
 * built from the `Host` header this guard is checking. An unknown port refuses everything.
 */

type Port = string | number | undefined

function localHosts(port: Port): string[] | null {
  if (port === undefined || port === '') return null
  return [`127.0.0.1:${port}`, `localhost:${port}`]
}

/** True when `host` is `127.0.0.1:<port>` or `localhost:<port>`. A missing `Host` is refused. */
export function checkHost(host: string | null | undefined, port: Port): boolean {
  const allowed = localHosts(port)
  if (!allowed || !host) return false
  return allowed.includes(host.toLowerCase())
}

/** True when there is no `Origin`, or it is `http://127.0.0.1:<port>` or `http://localhost:<port>`. */
export function checkOrigin(origin: string | null | undefined, port: Port): boolean {
  if (origin === null || origin === undefined) return true
  const allowed = localHosts(port)
  if (!allowed) return false
  return allowed.some(h => `http://${h}` === origin.toLowerCase())
}

/** The 403 a refused request gets. It carries no CORS header. */
export function forbidden(reason: string): Response {
  return new Response(`Forbidden: ${reason}\n`, {
    status: 403,
    headers: { 'content-type': 'text/plain; charset=utf-8' },
  })
}

/** Applies both checks to `headers`; returns the 403 to send, or null when the request may go on. */
export function guardRequest(headers: Headers, port: Port): Response | null {
  if (!checkHost(headers.get('host'), port)) return forbidden('host')
  if (!checkOrigin(headers.get('origin'), port)) return forbidden('origin')
  return null
}
