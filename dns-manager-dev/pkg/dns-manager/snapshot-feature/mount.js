import { createApp } from 'vue';
import SnapshotFeature from './pages/SnapshotFeature.vue';
import SnapshotGate from './pages/SnapshotGate.vue';
import TasksPage from './pages/Tasks.vue';
import * as Vue from 'vue';
import { component } from '../../../../rancher-common-ui/client/index.mjs';
// Administration › Logs: the shared Common.UI LogViewer over entries the manager already holds.
export function mountLogs(element,entries){const LogViewer=component('LogViewer',Vue);const app=createApp({render:()=>Vue.h(LogViewer,{entries,caption:'DNS Manager Logs',emptyMessage:'No browser events, processes or snapshots are recorded in this scope.'})});app.mount(element);return ()=>app.unmount();}
// Administration › Tasks: background tasks from the snapshot service (Common.UI TaskList).
export function mountTasks(element){const app=createApp(TasksPage);app.mount(element);return ()=>app.unmount();}
export function mountSnapshotFeature(element,adapter){const app=createApp(SnapshotFeature,adapter);app.provide('rancher.common-ui.help',()=>element.closest('#dns-manager-interface')?.querySelector('[aria-label="Page help"]')?.click());app.mount(element);return ()=>app.unmount();}
export function mountSnapshotGate(element,props){const app=createApp(SnapshotGate,props);const instance=app.mount(element);return {checkNow:()=>instance.checkNow(),snapshotId:()=>instance.snapshotId(),unmount:()=>app.unmount()};}
