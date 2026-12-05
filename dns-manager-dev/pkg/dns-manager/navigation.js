import { reactive } from 'vue';
export const GROUP = 'dnsManager';
export const routeName = section => `c-cluster-explorer-dns-manager-${section}`;
export const pages = [
  ['overview','Overview'],['sources','Sources'],['zones','Zones'],['instances','Instances'],
  ['pending','Pending Rollouts'],['processes','Running Processes'],
  ['snapshots','Snapshots'],['diagnostics','Diagnostics'],['logs','Logs'],['tasks','Tasks'],['settings','Settings'],['help','Help']
];
// Common.UI navigation grouping. Sources hold DNS server endpoints and credential references,
// so they live in Config with Settings; Diagnostics and Logs are Administration. Help stays last.
export const SECTIONS = ['Operations','Config','Administration'];
export const pageSection = {pending:'Operations',processes:'Operations',snapshots:'Operations',sources:'Config',settings:'Config',diagnostics:'Administration',logs:'Administration',tasks:'Administration'};
// Populated by observations; sample zone names must never become native cluster inventory.
export const navigationState = reactive({ zones: [], counts: {}, phase:'idle', failures:{}, tones:{} });
export function routeFor(section, cluster) {
  const params = { cluster, product:'explorer' }, query = {};
  if (section.startsWith('source:')) { query.editor=section.slice(7);section='sources'; }
  else if (section==='zone:new') { query.editor='new';section='zones'; }
  else if (section.startsWith('record:')) { params.zone=section.slice(7);query.editor='record';section='zone'; }
  else if (section.startsWith('zone:')) { params.zone=section.slice(5);section='zone'; }
  return { name:routeName(section),params,query };
}
