<script setup lang="ts">
// Common.UI TaskDialog: progress for a background task. Closing it never stops the task;
// it keeps running on the server and stays on the Tasks page.
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import Modal from './Modal.vue';
import TaskProgress from './TaskProgress.vue';
interface Task { id: string; label: string; status: string; total: number; done: number; failed: number; error?: string }
const props = withDefaults(defineProps<{ task: Task; load?: (id: string) => Promise<Task>; interval?: number; tasksLabel?: string }>(), { interval: 1000, tasksLabel: 'View Tasks' });
const emit = defineEmits<{ close: []; 'open-tasks': [] }>();
const current = ref<Task>(props.task);
const finished = computed(() => ['succeeded', 'failed', 'cancelled'].includes(current.value.status));
let timer: any;
const stop = () => { clearInterval(timer); timer = undefined; };
const poll = () => {
  stop();
  if (!props.load || finished.value) return;
  timer = setInterval(() => { props.load?.(current.value.id).then(next => { current.value = next; if (finished.value) stop(); }, () => { /* keep the last state and retry */ }); }, props.interval);
};
watch(() => props.task, next => { current.value = next; poll(); }, { immediate: true });
onBeforeUnmount(stop);
</script>
<template>
  <Modal :title="current.label" @close="emit('close')">
    <TaskProgress :task="current" />
    <p v-if="!finished" class="rcui-task-note">You can close this or leave the page. The task keeps running on the server and shows on the Tasks page.</p>
    <template #actions>
      <button type="button" @click="emit('close')">{{ finished ? 'Done' : 'Run In Background' }}</button>
      <button v-if="tasksLabel" type="button" class="rcui-secondary" @click="emit('close'); emit('open-tasks')">{{ tasksLabel }}</button>
    </template>
  </Modal>
</template>
