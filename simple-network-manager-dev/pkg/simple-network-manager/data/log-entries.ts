import { computed } from 'vue';
import { diagnosticRows } from './diagnostic-logs';
import { runningProcesses } from './running-processes';
import { storedSnapshots } from './stored-snapshots';
import { contextMatches } from './namespace-context';
// The admin Logs page is built only from data the manager already holds: Diagnostics rows,
// Running Processes and stored snapshot (rollout history) records. Process configuration,
// receipts and Secret data are never copied in; only names, counts and status.
export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'audit';
export interface LogEntry { id: string; at: string | number; level: LogLevel; source: string; actor?: string; message: string; details?: Record<string, string | number | boolean | null> }
const LEVEL: Record<string, LogLevel> = { DEBUG: 'debug', INFO: 'info', WARN: 'warn', WARNING: 'warn', ERROR: 'error' };
export const logEntries = computed<LogEntry[]>(() => [
  ...diagnosticRows.value.filter(row => contextMatches(row.namespace)).map((row, index) => ({ id: `diagnostic:${row.time}:${index}`, at: row.time, level: LEVEL[row.severity] || 'info', source: row.source, message: row.message, details: { namespace: row.namespace, origin: 'Diagnostics' } })),
  ...runningProcesses.filter(process => contextMatches(process.namespace)).map(process => ({ id: `process:${process.id}`, at: process.startedAt, level: (process.failed ? 'error' : 'audit') as LogLevel, source: 'Running Processes', actor: process.simulated ? 'Preview simulation' : undefined, message: `${process.category}: ${process.name} · ${process.status}`, details: { namespace: process.namespace || 'Global', progress: `${process.progress}%`, resources: process.resources.length, finished: process.finishedAt ? new Date(process.finishedAt).toISOString() : null, simulated: process.simulated, origin: 'Running Processes' } })),
  ...storedSnapshots.value.map(record => ({ id: `snapshot:${record.id}`, at: record.createdAt, level: 'audit' as LogLevel, source: 'Snapshots', message: `Snapshot ${record.name} stored`, details: { routes: record.routeIds?.length ?? 0, publications: record.publications, services: record.services, encrypted: !!record.encrypted, origin: 'Rollout history' } }))
]);
