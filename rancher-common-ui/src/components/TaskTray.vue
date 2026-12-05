<script setup lang="ts">
// Common.UI TaskTray: running count and a red badge with the number of failed tasks. Opens the Tasks page.
import { computed } from 'vue';
const props = defineProps<{ running: number; failed: number }>();
const emit = defineEmits<{ open: [] }>();
const summary = computed(() => [props.running ? `${props.running} running` : 'No running tasks', props.failed ? `${props.failed} failed` : ''].filter(Boolean).join(', '));
</script>
<template>
  <button type="button" class="rcui-task-tray" :data-running="running ? 'true' : 'false'" :aria-label="`Tasks: ${summary}`" :title="`Tasks: ${summary}`" @click="emit('open')">
    <span class="rcui-task-tray-icon" aria-hidden="true"><span v-if="running" class="rcui-task-spin"></span><template v-else>☰</template></span>
    <span>Tasks</span>
    <span v-if="running" class="rcui-task-tray-running" aria-hidden="true">{{ running }}</span>
    <span v-if="failed" class="rcui-task-tray-badge" aria-hidden="true">{{ failed > 99 ? '99+' : failed }}</span>
  </button>
</template>
