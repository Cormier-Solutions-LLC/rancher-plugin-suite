<script setup lang="ts">
// Administration › Tasks: background tasks from the snapshot service (Common.UI TaskList).
import * as Vue from 'vue';
import { component } from '../../../../rancher-common-ui/client/index.mjs';
import PageSummary from './PageSummary.vue';
import { loadTask, loadTaskPage, openTask, saveTaskSettings, taskSettings, TASK_RETENTION_DAYS } from '../data/snapshot-tasks';
import { displaySettings } from '../data/display-settings';
const TaskList = component('TaskList', Vue), TaskDialog = component('TaskDialog', Vue), FormDialog = component('FormDialog', Vue);
const revision = Vue.ref(0), retention = Vue.ref(TASK_RETENTION_DAYS), editing = Vue.ref(false), error = Vue.ref(''), total = Vue.ref(0);
const load = async (query: any) => { const page = await loadTaskPage(query); total.value = page.total ?? page.rows.length; return page; };
const showTask = (task: any) => { openTask.value = task; }, closeTask = () => { openTask.value = null; };
let timer: any;
Vue.onMounted(() => { taskSettings().then(s => { retention.value = s.retentionDays; }, () => {}); timer = setInterval(() => { revision.value++; }, 5000); });
Vue.onBeforeUnmount(() => clearInterval(timer));
async function save(form: HTMLFormElement) {
  error.value = '';
  try { retention.value = (await saveTaskSettings(Number(new FormData(form).get('retentionDays')))).retentionDays; editing.value = false; revision.value++; }
  catch (e: any) { error.value = e.message; throw e; }
}
</script>
<template>
  <section class="tasks-page rcui-fill">
    <PageSummary :count="total" label="Tasks" help="Bulk actions run on the snapshot service as background tasks. Closing a progress window or leaving the page never stops a task. You see the tasks you started; finished tasks are deleted after the retention period." />
    <p v-if="displaySettings.previewMode" class="preview-note" role="note">Preview tasks run against the local snapshot service.</p>
    <TaskList :load="load" :revision="revision" :retention-days="retention" caption="Network Manager Tasks" @open="showTask">
      <template #toolbar><button type="button" class="header-action" @click="error = ''; editing = true">Retention</button></template>
    </TaskList>
    <TaskDialog v-if="openTask" :task="openTask" :load="loadTask" tasks-label="" @close="closeTask" />
    <FormDialog v-if="editing" title="Task Retention" submit-label="Save" :error="error" :on-submit="save" @close="editing = false">
      <label>Days to keep finished tasks<input name="retentionDays" type="number" min="1" max="3650" step="1" required :value="retention"></label>
      <p>Applies to every Network Manager user. Running and queued tasks are never removed. Default {{ TASK_RETENTION_DAYS }} days.</p>
    </FormDialog>
  </section>
</template>
<style scoped>.tasks-page{gap:12px}.preview-note{margin:0;font-size:12px;color:var(--muted,#a5b1c3)}</style>
