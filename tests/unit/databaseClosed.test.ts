import { test } from 'node:test';
import assert from 'node:assert/strict';
import { db } from '@/database';
import { isDatabaseClosed, noteDatabaseError, resetDatabaseStatusForTests, subscribeDatabaseStatus } from '@/lib/databaseStatus';

test('a versionchange that closes the database is announced, not only logged', () => {
  resetDatabaseStatusForTests();
  let heard = 0;
  const off = subscribeDatabaseStatus(() => heard++);
  const warn = console.warn; console.warn = () => undefined;
  try {
    (db.on as unknown as { versionchange: { fire: (e: unknown) => void } }).versionchange.fire({});
  } finally { console.warn = warn; }
  assert.equal(isDatabaseClosed(), true);
  assert.equal(heard, 1);
  off();
});

test('a swallowed DatabaseClosedError still marks the database closed', () => {
  resetDatabaseStatusForTests();
  noteDatabaseError(new Error('x'));
  assert.equal(isDatabaseClosed(), false);
  noteDatabaseError(Object.assign(new Error('closed'), { name: 'DatabaseClosedError' }));
  assert.equal(isDatabaseClosed(), true);
});
