/**
 * The request's body as a JSON object, or the 400 the agent routes return when it is not one
 * (an array, a string, invalid JSON, no body).
 */
export async function readJsonObject(request: Request): Promise<Record<string, unknown> | Response> {
  let body: unknown
  try {
    body = await request.json()
  } catch {
    body = undefined
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return Response.json({ error: 'Body must be a JSON object' }, { status: 400 })
  }
  return body as Record<string, unknown>
}
