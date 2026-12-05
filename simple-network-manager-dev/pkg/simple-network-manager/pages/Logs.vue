<script setup lang="ts">
import * as Vue from 'vue';
import { component } from '../../../../rancher-common-ui/client/index.mjs';
import PageSummary from './PageSummary.vue';
import { logEntries } from '../data/log-entries';
import { displaySettings } from '../data/display-settings';
const LogViewer = component('LogViewer', Vue);
</script>
<template>
  <section class="logs-page rcui-fill">
    <PageSummary :count="logEntries.length" label="Log Entries" help="Admin log of Diagnostics events, Running Processes and stored snapshots in the active namespace scope. Search covers message, source, actor and details on every page. Secret values, tokens and request bodies are never shown." />
    <p v-if="displaySettings.previewMode" class="preview-note" role="note">Preview entries come from demo Diagnostics data and this browser session.</p>
    <LogViewer :entries="logEntries" caption="Network Manager Logs" empty-message="No Diagnostics events, processes or snapshots are recorded in this scope." />
  </section>
</template>
<style scoped>.logs-page{gap:12px}.preview-note{margin:0;font-size:12px;color:var(--muted,#a5b1c3)}</style>
