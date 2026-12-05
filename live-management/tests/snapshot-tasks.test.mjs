import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTaskStore, retentionDays, shortReason, taskQuery, taskRoute } from '../snapshot-tasks.mjs';

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), 'snapshot-tasks-'));
  try { await fn(root); } finally { await rm(root, { recursive: true, force: true, maxRetries: 5 }); }
}

test('a bulk task returns at once, works item by item and records short failure reasons', () => withRoot(async root => {
  const done = [];
  const store = createTaskStore({ root, handlers: { 'snapshots.delete': async item => { if (item === id(2)) throw new Error('Snapshot not found.\n    at secret stack'); done.push(item); } } });
  await store.init();
  const task = await store.start({ kind: 'snapshots.delete', label: 'Delete 3 snapshots', owner: 'user-a', items: [id(1), id(2), id(3)] });
  assert.equal(task.status, 'queued');
  assert.equal(task.total, 3);
  assert.equal('items' in task, false, 'item ids stay on the server');
  await store.idle();
  const finished = store.get(task.id, 'user-a');
  assert.equal(finished.status, 'failed');
  assert.equal(finished.done, 3);
  assert.equal(finished.failed, 1);
  assert.equal(finished.error, '1 of 3 failed: Snapshot not found.');
  assert.deepEqual(done, [id(1), id(3)]);
  assert.equal(store.get(task.id, 'user-b'), null, 'members see only their own tasks');
  assert.deepEqual(store.summary('user-a'), { running: 0, failed: 1 });
  store.stop();
}));

test('a restart resumes an unfinished task after the last saved item', () => withRoot(async root => {
  const saved = { id: id(9), kind: 'snapshots.delete', label: 'Delete 3 snapshots', status: 'running', total: 3, done: 1, failed: 0, owner: 'user-a', createdAt: '2026-12-01T10:00:00.000Z', items: [id(1), id(2), id(3)], failures: [] };
  await (await import('node:fs/promises')).mkdir(join(root, '.tasks'), { recursive: true });
  await writeFile(join(root, '.tasks', `${saved.id}.json`), JSON.stringify(saved));
  const done = [];
  const store = createTaskStore({ root, handlers: { 'snapshots.delete': async item => { done.push(item); } }, now: () => new Date('2026-12-01T10:05:00Z') });
  await store.init();
  await store.idle();
  assert.deepEqual(done, [id(2), id(3)], 'the first item is not repeated');
  assert.equal(store.get(saved.id, null).status, 'succeeded');
  assert.equal(JSON.parse(await readFile(join(root, '.tasks', `${saved.id}.json`), 'utf8')).done, 3);
  store.stop();
}));

test('pages follow the server grid contract and finished tasks expire after the retention period', () => withRoot(async root => {
  let clock = new Date('2026-12-01T00:00:00Z');
  const store = createTaskStore({ root, handlers: { 'snapshots.delete': async () => {} }, now: () => clock });
  await store.init();
  for (let n = 0; n < 27; n++) {
    clock = new Date(Date.parse('2026-12-01T00:00:00Z') + n * 1000);
    await store.start({ kind: 'snapshots.delete', label: `Delete snapshot ${n}`, owner: 'user-a', items: [id(n)] });
  }
  await store.idle();
  const first = store.page(taskQuery(new URLSearchParams('page=1')), 'user-a');
  assert.equal(first.rows.length, 25);
  assert.equal(first.hasNext, true);
  assert.equal(first.total, 27);
  assert.equal(first.rows[0].label, 'Delete snapshot 26', 'newest first');
  assert.equal(store.page({ page: 1, filter: 'snapshot 3', sort: '' }, 'user-a').total, 1);
  assert.throws(() => taskQuery(new URLSearchParams('sort=owner')), /Unsupported sort/);
  assert.equal((await store.settings()).retentionDays, 30);
  clock = new Date('2026-12-09T00:00:00Z');
  await store.saveSettings({ retentionDays: 7 });
  assert.equal(store.page({ page: 1, filter: '', sort: '' }, 'user-a').total, 0, 'expired tasks are deleted');
  assert.deepEqual((await readdir(join(root, '.tasks'))).filter(name => name.endsWith('.json')), ['settings.json']);
  await assert.rejects(store.saveSettings({ retentionDays: 0 }), /1 to 3650/);
  store.stop();
}));

test('task routes answer only task paths and report validation errors', () => withRoot(async root => {
  const store = createTaskStore({ root, handlers: { 'snapshots.delete': async () => {} } });
  await store.init();
  const replies = [];
  const call = (path, method = 'GET', body) => taskRoute({ store, url: new URL(path, 'http://local'), method, owner: null, readJson: async () => body, send: (status, data) => replies.push({ status, data }) });
  assert.equal(await call('/api/snapshots'), false);
  assert.equal(await call('/api/snapshot-tasks/summary'), true);
  assert.deepEqual(replies.at(-1), { status: 200, data: { running: 0, failed: 0 } });
  await call('/api/snapshot-tasks?sort=bad');
  assert.equal(replies.at(-1).status, 400);
  await call('/api/snapshot-tasks/settings', 'PUT', { retentionDays: 14 });
  assert.deepEqual(replies.at(-1), { status: 200, data: { retentionDays: 14 } });
  await call(`/api/snapshot-tasks/${id(1)}`);
  assert.equal(replies.at(-1).status, 404);
  assert.equal(shortReason(new Error('x'.repeat(300))).length, 160);
  assert.equal(retentionDays('abc'), 30);
  store.stop();
}));
