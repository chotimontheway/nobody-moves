import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ADDR } from '../shared/chain.js';
import { fileOf } from './store.js';
import { who } from './testing.js';

test('a new contract means a new database', () => {
  assert.match(fileOf(ADDR.rooms), /^[0-9a-f]{16}\.db$/);
  assert.notEqual(fileOf(who(1)), fileOf(ADDR.rooms));
  assert.equal(fileOf(ADDR.rooms.toLowerCase()), fileOf(ADDR.rooms));
});
