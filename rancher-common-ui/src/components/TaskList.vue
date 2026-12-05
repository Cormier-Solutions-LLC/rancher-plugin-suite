<script setup lang="ts">
// Common.UI TaskList: background tasks newest first, paged by the server (25 rows, search,
// allowlisted sort) with a status key. Selecting a task shows its progress again.
import { onBeforeUnmount, ref, watch } from 'vue';
import DataGrid from './DataGrid.vue';
import ActionIcon from './ActionIcon.vue';
import TaskProgress from './TaskProgress.vue';
interface Task { id: string; label: string; status: string; total: number; done: number; failed: number; createdAt: string; finishedAt?: string; error?: string; owner?: string }
interface Page { rows: Task[]; hasNext: boolean; total?: number }
const props = withDefaults(defineProps<{ load: (query: { page: number; pageSize: number; filter: string; sort: string }) => Promise<Page>; revision?: number; retentionDays?: number; showOwner?: boolean; caption?: string }>(), { revision: 0, retentionDays: 30, showOwner: false, caption: 'Tasks' });
const emit = defineEmits<{ open: [task: Task] }>();
const KEYS = [['queued', 'Queued', 'Waiting to start'], ['running', 'Running', 'Working through its items'], ['succeeded', 'Succeeded', 'Every item finished'], ['failed', 'Failed', 'One or more items failed'], ['cancelled', 'Cancelled', 'Stopped before it finished']];
const LABEL: Record<string, string> = Object.fromEntries(KEYS.map(([value, label]) => [value, label]));
const page = ref(1), typed = ref(''), filter = ref(''), sort = ref(''), rows = ref<Task[]>([]), hasNext = ref(false), total = ref<number | undefined>(), error = ref(''), loading = ref(false);
let timer: any, request = 0;
const when = (iso?: string) => iso ? new Date(iso).toLocaleString() : '—';
async function fetchPage() {
  const id = ++request; loading.value = true;
  try { const result = await props.load({ page: page.value, pageSize: 25, filter: filter.value, sort: sort.value }); if (id !== request) return; rows.value = result.rows.slice(0, 25); hasNext.value = result.hasNext; total.value = result.total; error.value = ''; }
  catch (e: any) { if (id === request) error.value = e?.message || 'Tasks could not load.'; }
  finally { if (id === request) loading.value = false; }
}
watch(typed, next => { clearTimeout(timer); timer = setTimeout(() => { filter.value = next.trim(); page.value = 1; }, 300); });
watch([page, filter, sort, () => props.revision, () => props.load], fetchPage, { immediate: true });
onBeforeUnmount(() => clearTimeout(timer));
watch(sort, () => { page.value = 1; });
</script>
<template>
  <section class="rcui-task-list rcui-fill" :aria-label="caption">
    <div class="rcui-task-list-controls">
      <label>Search Tasks<input v-model="typed" type="search" placeholder="Task, status or reason…" aria-label="Search tasks"></label>
      <label>Order<select v-model="sort" aria-label="Order tasks"><option value="">Newest first</option><option value="createdAt">Oldest first</option><option value="label">Task A–Z</option><option value="-label">Task Z–A</option><option value="status">Status</option></select></label>
      <ul class="rcui-task-legend" aria-label="Task status key"><li v-for="[value, label, description] in KEYS" :key="value" :title="description"><span class="rcui-task-dot" :class="value" aria-hidden="true"></span>{{ label }}</li></ul>
      <slot name="toolbar" />
    </div>
    <p v-if="error" class="rcui-task-error" role="alert">{{ error }}</p>
    <DataGrid :caption="caption" :searchable="false" :paginate="false" :lockable="false" storage-key="rcui-tasks">
      <thead><tr><th>Task</th><th>Status</th><th>Progress</th><th v-if="showOwner">Started By</th><th>Started</th><th>Finished</th><th>Reason</th><th class="actions-column">Actions</th></tr></thead>
      <tbody><tr v-for="task in rows" :key="task.id"><td>{{ task.label }}</td><td><span class="rcui-task-dot" :class="task.status" aria-hidden="true"></span> {{ LABEL[task.status] || task.status }}</td><td>{{ task.done }} of {{ task.total }} done<template v-if="task.failed"> · {{ task.failed }} failed</template></td><td v-if="showOwner">{{ task.owner || '—' }}</td><td>{{ when(task.createdAt) }}</td><td>{{ when(task.finishedAt) }}</td><td>{{ task.error || '' }}</td><td class="actions-column"><button type="button" class="icon-action" :aria-label="`Show progress for ${task.label}`" :title="`Show progress for ${task.label}`" @click="emit('open', task)"><ActionIcon icon="details" /></button></td></tr></tbody>
    </DataGrid>
    <p v-if="!rows.length && !loading && !error" class="rcui-logs-empty" role="status">No tasks yet. Bulk actions show here while they run and afterwards.</p>
    <nav class="rcui-pager" :aria-label="`${caption} Pages`"><button type="button" :disabled="page <= 1" @click="page--">Previous</button><span class="rcui-pager-page" aria-current="page">Page {{ page }}<template v-if="total !== undefined"> · Rows {{ total ? (page - 1) * 25 + 1 : 0 }}–{{ (page - 1) * 25 + rows.length }} of {{ total }}</template></span><button type="button" :disabled="!hasNext" @click="page++">Next</button></nav>
    <p class="rcui-task-retention">Finished tasks are kept for {{ retentionDays }} days.</p>
  </section>
</template>
