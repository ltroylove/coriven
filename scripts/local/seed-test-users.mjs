// `npm run db:local:users`: creates the made-up test accounts in the local Supabase stack through
// its auth admin API. Idempotent: an account that already exists is skipped. Refuses a non-local URL.
import { assertLocalUrl } from './local-env.mjs';
import { readLocalStatus } from './dev-local.mjs';
import { TEST_USERS, usersToCreate } from './test-users.mjs';

async function admin(url, serviceRoleKey, path, init = {}) {
  const response = await fetch(`${url}/auth/v1/admin/${path}`, {
    ...init,
    headers: {
      apikey: serviceRoleKey,
      Authorization: `Bearer ${serviceRoleKey}`,
      'Content-Type': 'application/json',
      ...init.headers,
    },
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(`${init.method ?? 'GET'} ${path}: ${response.status} ${body.msg ?? body.message ?? ''}`.trim());
  }
  return body;
}

async function existingEmails(url, serviceRoleKey) {
  const emails = [];
  for (let page = 1; ; page += 1) {
    const body = await admin(url, serviceRoleKey, `users?page=${page}&per_page=100`);
    const users = body.users ?? [];
    emails.push(...users.map((user) => user.email).filter(Boolean));
    if (users.length < 100) return emails;
  }
}

async function main() {
  const { url, serviceRoleKey } = readLocalStatus();
  try {
    assertLocalUrl(url);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
  if (!serviceRoleKey) {
    console.error('The local stack reported no service-role key.');
    process.exit(1);
  }

  const toCreate = usersToCreate(await existingEmails(url, serviceRoleKey), TEST_USERS);
  const creating = new Set(toCreate.map((user) => user.email));
  for (const user of TEST_USERS) {
    if (!creating.has(user.email)) console.log(`Skipped ${user.email}: already there.`);
  }
  for (const user of toCreate) {
    await admin(url, serviceRoleKey, 'users', {
      method: 'POST',
      body: JSON.stringify({
        email: user.email,
        password: user.password,
        email_confirm: true,
        user_metadata: { display_name: user.displayName },
      }),
    });
    console.log(`Created ${user.email}.`);
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
