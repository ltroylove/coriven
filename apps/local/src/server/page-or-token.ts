import { checkOrigin } from './guards'
import { requireToken } from './tokens'

/**
 * For a route the browser page calls as well as the token clients (the chat). The middleware's
 * guards still run first; this adds that the request must either carry the service's own `Origin`,
 * which the page's `fetch` sends, or a valid `cvn_` token. The guards alone let a request with no
 * `Origin` through, so without this a local process could call the route with neither.
 *
 * Returns null when the request may go on, and the 401 to send otherwise. The port is
 * `process.env.PORT`, as in `middleware.ts`; an unknown port accepts no origin.
 */
export async function requirePageOrToken(request: Request): Promise<Response | null> {
  const origin = request.headers.get('origin')
  if (origin !== null && checkOrigin(origin, process.env.PORT)) return null
  return requireToken(request)
}
