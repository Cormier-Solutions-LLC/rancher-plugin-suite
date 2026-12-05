// Background tasks for the manager snapshot services (Common.UI 0.5.0). A bulk action
// records a task and returns it at once; the runner works through the items one at a
// time and saves progress after each, so a restart resumes the task instead of losing it.
// Records hold item ids, counts and short reasons only: never snapshot contents,
// passwords or Secret values.
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

export const TASK_PAGE_SIZE = 25;
export const TASK_RETENTION_DAYS = 30;
const FINISHED = new Set(['succeeded', 'failed', 'cancelled']);
const TASK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SORTS = {
  '': (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  createdAt: (a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
  '-createdAt': (a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id),
  label: (a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id),
  '-label': (a, b) => b.label.localeCompare(a.label) || b.id.localeCompare(a.id),
  status: (a, b) => a.status.localeCompare(b.status) || b.createdAt.localeCompare(a.createdAt),
  '-status': (a, b) => b.status.localeCompare(a.status) || b.createdAt.localeCompare(a.createdAt),
};
export const TASK_SORT_KEYS = Object.keys(SORTS);

/** A short, single-line reason: never stack traces, at most 160 characters. */
export const shortReason = error =>
  (String(error?.message ?? error ?? 'Failed').split('\n')[0].trim() || 'Failed').slice(0, 160);

/** Retention in whole days, 1 to 3650, defaulting to 30. */
export const retentionDays = value => {
  const days = Number(value);
  return Number.isInteger(days) && days >= 1 && days <= 3650 ? days : TASK_RETENTION_DAYS;
};

/** The task as the browser sees it (Common.UI TaskInfo): no item ids, no per-item reasons. */
export function taskInfo(task) {
  return {
    id: task.id,
    label: task.label,
    status: task.status,
    total: task.total,
    done: task.done,
    failed: task.failed,
    createdAt: task.createdAt,
    ...(task.finishedAt ? { finishedAt: task.finishedAt } : {}),
    ...(task.error ? { error: task.error } : {}),
    ...(task.owner ? { owner: task.owner } : {}),
  };
}

/** Validates a server grid query: one-based page, 25 rows, filter and an allowlisted sort. */
export function taskQuery(params) {
  const read = name => (typeof params.get === 'function' ? params.get(name) : params[name]) ?? undefined;
  const page = Number(read('page') ?? 1);
  const filter = String(read('filter') ?? '').trim().slice(0, 200);
  const sort = String(read('sort') ?? '');
  if (!Number.isInteger(page) || page < 1 || page > 100000) throw Object.assign(new Error('Invalid page.'), { status: 400 });
  if (!TASK_SORT_KEYS.includes(sort)) throw Object.assign(new Error('Unsupported sort.'), { status: 400 });
  return { page, filter, sort };
}

/**
 * File-backed task store under `<root>/.tasks`. `handlers[kind](item)` does one item.
 * Owners see their own tasks; `owner` null (local preview) sees every task.
 */
export function createTaskStore({ root, handlers, now = () => new Date() }) {
  const dir = resolve(root, '.tasks');
  const settingsPath = resolve(dir, 'settings.json');
  const pathOf = id => resolve(dir, `${id}.json`);
  const tasks = new Map();
  const queue = [];
  let running = false;
  let purgeTimer;

  async function save(task) {
    const path = pathOf(task.id), temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(task), { mode: 0o600 });
    await rename(temporary, path);
  }
  const visible = (task, owner) => owner === null || owner === undefined || task.owner === owner;

  async function work() {
    if (running) return;
    running = true;
    try {
      while (queue.length) {
        const task = tasks.get(queue.shift());
        if (!task || FINISHED.has(task.status)) continue;
        const handler = handlers[task.kind];
        task.status = 'running';
        await save(task);
        for (let index = task.done; index < task.items.length; index++) {
          try {
            if (!handler) throw new Error('This task is no longer supported.');
            await handler(task.items[index]);
          } catch (error) {
            task.failed++;
            if (task.failures.length < 50) task.failures.push({ item: task.items[index], reason: shortReason(error) });
          }
          task.done = index + 1;
          await save(task);
        }
        task.status = task.failed ? 'failed' : 'succeeded';
        task.error = task.failed
          ? `${task.failed} of ${task.total} failed${task.failures[0] ? `: ${task.failures[0].reason}` : '.'}`.slice(0, 200)
          : undefined;
        task.finishedAt = now().toISOString();
        await save(task);
      }
    } finally {
      running = false;
    }
  }

  async function settings() {
    try {
      return { retentionDays: retentionDays(JSON.parse(await readFile(settingsPath, 'utf8')).retentionDays) };
    } catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) return { retentionDays: TASK_RETENTION_DAYS };
      throw error;
    }
  }

  async function purge() {
    const { retentionDays: days } = await settings();
    const cutoff = now().getTime() - days * 86400000;
    for (const task of [...tasks.values()])
      if (FINISHED.has(task.status) && Date.parse(task.finishedAt) < cutoff) {
        tasks.delete(task.id);
        await unlink(pathOf(task.id)).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
  }

  return {
    /** Loads saved tasks, resumes unfinished ones and starts hourly retention. */
    async init() {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      for (const name of await readdir(dir)) {
        const id = name.replace(/\.json$/, '');
        if (!TASK_ID.test(id)) continue;
        try {
          const task = JSON.parse(await readFile(resolve(dir, name), 'utf8'));
          tasks.set(task.id, task);
          if (!FINISHED.has(task.status)) queue.push(task.id);
        } catch {
          /* an unreadable record is skipped; it never blocks the service */
        }
      }
      queue.sort((a, b) => tasks.get(a).createdAt.localeCompare(tasks.get(b).createdAt));
      await purge();
      purgeTimer = setInterval(() => void purge().catch(() => {}), 3600000);
      purgeTimer.unref?.();
      void work();
    },
    stop() {
      clearInterval(purgeTimer);
    },
    /** Records the task and returns it at once; the work continues in the background. */
    async start({ kind, label, owner, items }) {
      if (!handlers[kind]) throw Object.assign(new Error('Unknown task.'), { status: 400 });
      if (!Array.isArray(items) || !items.length) throw Object.assign(new Error('Select at least one item.'), { status: 400 });
      const task = {
        id: randomUUID(),
        kind,
        label: String(label).slice(0, 120),
        status: 'queued',
        total: items.length,
        done: 0,
        failed: 0,
        owner: owner || '',
        createdAt: now().toISOString(),
        items: [...items],
        failures: [],
      };
      tasks.set(task.id, task);
      await save(task);
      const info = taskInfo(task);
      queue.push(task.id);
      void work();
      return info;
    },
    get(id, owner) {
      const task = tasks.get(id);
      return task && visible(task, owner) ? taskInfo(task) : null;
    },
    page({ page, filter, sort }, owner) {
      const needle = filter.toLowerCase();
      const rows = [...tasks.values()]
        .filter(task => visible(task, owner))
        .filter(task => !needle || [task.label, task.status, task.error || ''].join(' ').toLowerCase().includes(needle))
        .sort(SORTS[sort] || SORTS['']);
      const start = (page - 1) * TASK_PAGE_SIZE;
      return {
        rows: rows.slice(start, start + TASK_PAGE_SIZE).map(taskInfo),
        hasNext: rows.length > start + TASK_PAGE_SIZE,
        total: rows.length,
      };
    },
    summary(owner) {
      const mine = [...tasks.values()].filter(task => visible(task, owner));
      return {
        running: mine.filter(task => task.status === 'queued' || task.status === 'running').length,
        failed: mine.filter(task => task.status === 'failed').length,
      };
    },
    settings,
    async saveSettings(input) {
      const days = Number(input?.retentionDays);
      if (!Number.isInteger(days) || days < 1 || days > 3650)
        throw Object.assign(new Error('Keep finished tasks for 1 to 3650 days.'), { status: 400 });
      const temporary = `${settingsPath}.${randomUUID()}.tmp`;
      await writeFile(temporary, JSON.stringify({ retentionDays: days }), { mode: 0o600 });
      await rename(temporary, settingsPath);
      await purge();
      return { retentionDays: days };
    },
    /** Resolves when the queue is empty (tests). */
    async idle() {
      while (running || queue.length) await new Promise(done => setTimeout(done, 10));
    },
  };
}

/**
 * Handles `/api/snapshot-tasks` routes and returns true, or false when the path is not a
 * task route. `send(status, body)` writes the response; `owner` is the Rancher user
 * (null in the local preview, which shows every task).
 */
export async function taskRoute({ store, url, method, owner, readJson, send }) {
  const path = url.pathname;
  if (!path.startsWith('/api/snapshot-tasks')) return false;
  try {
    if (path === '/api/snapshot-tasks' && method === 'GET') send(200, store.page(taskQuery(url.searchParams), owner));
    else if (path === '/api/snapshot-tasks/summary' && method === 'GET') send(200, store.summary(owner));
    else if (path === '/api/snapshot-tasks/settings' && method === 'GET') send(200, await store.settings());
    else if (path === '/api/snapshot-tasks/settings' && method === 'PUT') send(200, await store.saveSettings(await readJson()));
    else {
      const match = path.match(/^\/api\/snapshot-tasks\/([0-9a-f-]{36})$/);
      const task = match && method === 'GET' ? store.get(match[1], owner) : null;
      if (task) send(200, task);
      else send(404, { error: 'Task not found.' });
    }
  } catch (error) {
    if (!error.status || error.status >= 500) throw error;
    send(error.status, { error: shortReason(error) });
  }
  return true;
}
