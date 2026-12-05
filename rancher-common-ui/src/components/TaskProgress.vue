<script setup lang="ts">
// Common.UI TaskProgress: status, "12 of 40 done · 2 failed", a bar and the short failure reason.
import { computed } from 'vue';
interface Task { id: string; label: string; status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'; total: number; done: number; failed: number; error?: string }
const props = defineProps<{ task: Task }>();
const LABEL = { queued: 'Queued', running: 'Running', succeeded: 'Succeeded', failed: 'Failed', cancelled: 'Cancelled' };
const counts = computed(() => `${props.task.done.toLocaleString()} of ${props.task.total.toLocaleString()} done${props.task.failed ? ` · ${props.task.failed.toLocaleString()} failed` : ''}`);
const percent = computed(() => Math.round((props.task.done / Math.max(1, props.task.total)) * 100));
</script>
<template>
  <div class="rcui-task-progress" :data-status="task.status">
    <div class="rcui-task-progress-head">
      <span class="rcui-task-dot" :class="task.status" aria-hidden="true"></span>
      <strong>{{ LABEL[task.status] || task.status }}</strong>
      <span class="rcui-task-counts" role="status">{{ counts }}</span>
    </div>
    <div class="rcui-task-bar" role="progressbar" :aria-label="`${task.label} progress`" aria-valuemin="0" :aria-valuemax="Math.max(1, task.total)" :aria-valuenow="task.done"><span :style="{ width: `${percent}%` }"></span></div>
    <p v-if="task.error" class="rcui-task-error" role="alert">{{ task.error }}</p>
  </div>
</template>
