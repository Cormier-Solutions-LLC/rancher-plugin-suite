<script setup lang="ts">
// Admin Logs page (Common.UI LogViewer): searchable, paged DataGrid of log and audit events
// with a details view. Managers pass entries built from data they already hold. Values that
// look like secrets are never shown, even if a caller passes them by mistake.
import { computed, ref } from 'vue';
import DataGrid from './DataGrid.vue';
import ActionIcon from './ActionIcon.vue';
import Modal from './Modal.vue';
type Level = 'debug' | 'info' | 'warn' | 'error' | 'audit';
interface Entry { id: string; at: string | number; level: Level; source: string; actor?: string; message: string; details?: Record<string, unknown> }
const props = withDefaults(defineProps<{ entries: Entry[]; caption?: string; emptyMessage?: string }>(), { caption: 'Logs', emptyMessage: 'No log entries are available.' });
const LABEL: Record<Level, string> = { debug: 'Debug', info: 'Info', warn: 'Warning', error: 'Error', audit: 'Audit' };
const SECRET_KEY = /(secret|token|password|passphrase|authorization|cookie|credential|private.?key|api.?key|bearer)/i;
const SECRET_TEXT = /\b(password|passphrase|token|secret|api[_-]?key|authorization)\s*[:=]\s*("[^"]*"|'[^']*'|\S+)/gi;
const BEARER = /\bBearer\s+[A-Za-z0-9._~+/-]+=*/g;
const scrub = (text: unknown) => String(text ?? '').replace(SECRET_TEXT, (_, name) => `${name}=[redacted]`).replace(BEARER, 'Bearer [redacted]');
const flat = (details: Record<string, unknown> = {}) => Object.entries(details).map(([key, value]) => [key, SECRET_KEY.test(key) ? '[redacted]' : scrub(typeof value === 'object' && value !== null ? JSON.stringify(value) : value)] as [string, string]);
const time = (at: string | number) => { const date = new Date(at); return Number.isNaN(date.getTime()) ? String(at) : date.toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'medium' }); };
const groupBy = ref<'' | 'level' | 'source' | 'actor'>('');
const level = ref<'' | Level>('');
const open = ref<Entry | null>(null);
const rows = computed(() => props.entries.filter(entry => !level.value || entry.level === level.value).map(entry => {
  const details = flat(entry.details);
  return { ...entry, actor: entry.actor || 'System', message: scrub(entry.message), details, epoch: new Date(entry.at).getTime() || 0, search: [LABEL[entry.level], entry.source, entry.actor || 'System', scrub(entry.message), ...details.flat()].join(' ') };
}).sort((a, b) => b.epoch - a.epoch));
const groupValue = (row: any) => groupBy.value === 'level' ? LABEL[row.level as Level] : groupBy.value === 'source' ? row.source : row.actor;
const groups = computed(() => groupBy.value ? [...new Set(rows.value.map(groupValue))].sort().map(name => ({ name, rows: rows.value.filter(row => groupValue(row) === name) })) : [{ name: '', rows: rows.value }]);
const shownDetails = computed(() => open.value ? [['Time', time(open.value.at)], ['Level', LABEL[open.value.level]], ['Source', open.value.source], ['Actor', open.value.actor || 'System'], ['Message', scrub(open.value.message)], ...flat(open.value.details)] : []);
</script>
<template>
  <section class="rcui-logs" :aria-label="caption">
    <div class="rcui-logs-controls">
      <label>Level<select v-model="level" aria-label="Filter by level"><option value="">All levels</option><option v-for="(label, key) in LABEL" :key="key" :value="key">{{ label }}</option></select></label>
      <label>Group by<select v-model="groupBy" aria-label="Group by"><option value="">No grouping</option><option value="level">Level</option><option value="source">Source</option><option value="actor">Actor</option></select></label>
      <slot name="controls" />
    </div>
    <DataGrid :caption="caption" search-label="Search logs" :default-sort-column="0" default-sort-descending storage-key="rcui-logs">
      <template v-if="$slots.toolbar" #toolbar><slot name="toolbar" /></template>
      <thead><tr><th>Time</th><th>Level</th><th>Source</th><th>Actor</th><th>Message</th><th class="actions-column">Actions</th></tr></thead>
      <tbody><template v-for="group in groups" :key="group.name"><tr v-if="groupBy"><th :colspan="6">{{ group.name }} <small>{{ group.rows.length }} entries</small></th></tr><tr v-for="row in group.rows" :key="row.id" :data-search="row.search"><td :data-sort="row.epoch">{{ time(row.at) }}</td><td><span class="rcui-log-level" :class="row.level">{{ LABEL[row.level] }}</span></td><td>{{ row.source }}</td><td>{{ row.actor }}</td><td class="rcui-log-message">{{ row.message }}</td><td class="actions-column"><button type="button" class="icon-action" :aria-label="`Details for ${LABEL[row.level]} at ${time(row.at)}`" :title="`Details for ${LABEL[row.level]} at ${time(row.at)}`" @click="open = props.entries.find(entry => entry.id === row.id) || null"><ActionIcon icon="details" /></button></td></tr></template></tbody>
    </DataGrid>
    <p v-if="!entries.length" class="rcui-logs-empty" role="status">{{ emptyMessage }}</p>
    <Modal v-if="open" :title="`${LABEL[open.level]} · ${open.source}`" @close="open = null"><dl class="rcui-log-details"><template v-for="[term, value] in shownDetails" :key="term"><dt>{{ term }}</dt><dd>{{ value }}</dd></template></dl><template #actions><button type="button" @click="open = null">Close</button></template></Modal>
  </section>
</template>
