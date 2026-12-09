import { NextResponse, type NextRequest } from 'next/server'
import { guardRequest } from './server/guards'

/**
 * Applies the Host and Origin guards to every path, `OPTIONS` included (ADR-017). It does only
 * these checks, so it needs no database. It runs on the Node runtime, where `process.env.PORT` is
 * the port Next is listening on.
 */
export function middleware(request: NextRequest): Response {
  return guardRequest(request.headers, process.env.PORT) ?? NextResponse.next()
}

export const config = {
  runtime: 'nodejs',
}
