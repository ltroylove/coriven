import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TEST_USERS, parseAdminResponse, usersToCreate } from './test-users.mjs';

test('parseAdminResponse returns the JSON body of a successful response', () => {
  assert.deepEqual(parseAdminResponse('GET users', 200, true, '{"users":[]}'), { users: [] });
});

test('parseAdminResponse throws on a successful response whose body is not JSON', () => {
  assert.throws(
    () => parseAdminResponse('GET users', 200, true, '<html>gateway</html>'),
    /GET users: 200 returned a body that is not JSON/,
  );
});

test('parseAdminResponse throws with the API message on a failed response', () => {
  assert.throws(
    () => parseAdminResponse('POST users', 422, false, '{"msg":"already registered"}'),
    { message: 'POST users: 422 already registered' },
  );
});

test('parseAdminResponse throws with the raw body on a failed response that is not JSON', () => {
  assert.throws(
    () => parseAdminResponse('GET users', 502, false, 'Bad Gateway'),
    { message: 'GET users: 502 Bad Gateway' },
  );
});

test('AC5: every test account has an @example.test email', () => {
  assert.ok(TEST_USERS.length > 0);
  for (const user of TEST_USERS) {
    assert.match(user.email, /^[^@\s]+@example\.test$/, user.email);
    assert.equal(typeof user.password, 'string');
    assert.ok(user.password.length >= 6);
    assert.equal(typeof user.displayName, 'string');
  }
});

test('AC6: usersToCreate returns every account when none exists', () => {
  assert.deepEqual(usersToCreate([], TEST_USERS), TEST_USERS);
});

test('AC6: usersToCreate returns none when all exist', () => {
  const existing = TEST_USERS.map((user) => user.email);
  assert.deepEqual(usersToCreate(existing, TEST_USERS), []);
});

test('AC6: a second run, given the first run\'s emails, creates nothing', () => {
  const unrelated = ['someone@example.test'];
  const firstRun = usersToCreate(unrelated, TEST_USERS);
  const afterFirst = [...unrelated, ...firstRun.map((user) => user.email)];
  assert.deepEqual(usersToCreate(afterFirst, TEST_USERS), []);
});

test('AC6: usersToCreate matches existing emails case-insensitively', () => {
  const existing = TEST_USERS.map((user) => user.email.toUpperCase());
  assert.deepEqual(usersToCreate(existing, TEST_USERS), []);
});
