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
export function usersToCreate(existingEmails, wanted = TEST_USERS) {
  const existing = new Set([...existingEmails].map((email) => String(email).toLowerCase()));
  return wanted.filter((user) => !existing.has(user.email.toLowerCase()));
}
