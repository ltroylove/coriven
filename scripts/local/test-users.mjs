// The made-up accounts `npm run db:local:users` seeds into the local stack. Local only: the
// password below is not a secret and must never be used anywhere else.

/** @typedef {{ email: string, password: string, displayName: string }} TestUser */

/** @type {readonly TestUser[]} */
export const TEST_USERS = Object.freeze([
  Object.freeze({
    email: 'alex.tester@example.test',
    password: 'local-only-password-1',
    displayName: 'Alex Tester',
  }),
]);

/**
 * The accounts in `wanted` whose email is not already in `existingEmails` (case-insensitive).
 * This is what makes the seed idempotent.
 * @param {Iterable<string>} existingEmails
 * @param {readonly TestUser[]} [wanted]
 * @returns {TestUser[]}
 */
/**
 * Reads an auth admin API response body. A successful response must be JSON: an unreadable one
 * throws rather than passing as an empty result. A failed response throws with the API's message,
 * or the raw body when it is not JSON.
 * @param {string} label what was asked, e.g. `GET users`
 * @param {number} status
 * @param {boolean} ok
 * @param {string} text the response body
 * @returns {any}
 */
export function parseAdminResponse(label, status, ok, text) {
  let body;
  let parseError;
  try {
    body = text ? JSON.parse(text) : {};
  } catch (error) {
    parseError = error;
  }
  if (!ok) {
    const detail = body ? (body.msg ?? body.message ?? '') : text.slice(0, 200);
    throw new Error(`${label}: ${status} ${detail}`.trim());
  }
  if (parseError) {
    throw new Error(`${label}: ${status} returned a body that is not JSON: ${parseError.message}`);
  }
  return body;
}

export function usersToCreate(existingEmails, wanted = TEST_USERS) {
  const existing = new Set([...existingEmails].map((email) => String(email).toLowerCase()));
  return wanted.filter((user) => !existing.has(user.email.toLowerCase()));
}
