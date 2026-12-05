export const GROUP = 'simpleNetworkManager';
export const SETTINGS_GROUP = 'simpleNetworkManagerSettings';
// Common.UI navigation grouping: routing inventory first, then Operations, Config
// (issuers hold ACME accounts and DNS credentials) and Administration; Help stays last.
export type Section = 'Operations' | 'Config' | 'Administration';
export interface ManagerPage { name: string; label: string; parent?: 'settings'; hidden?: boolean; section?: Section }
export const PAGES: ManagerPage[] = [
  { name: 'overview', label: 'Overview' },
  { name: 'publish-service', label: 'Connection editor', hidden: true },
  { name: 'certificates', label: 'TLS & Certificates' },
  { name: 'port-configurations', label: 'Port Configurations' },
  { name: 'pending-rollouts', label: 'Pending Rollouts', section: 'Operations' },
  { name: 'running-processes', label: 'Running Processes', section: 'Operations' },
  { name: 'history', label: 'Snapshots', section: 'Operations' },
  { name: 'snapshot-coverage', label: 'Snapshot Coverage', hidden: true },
  { name: 'merge-snapshots', label: 'Merge Snapshots', hidden: true },
  { name: 'issuer-profiles', label: 'TLS Issuer Profiles', section: 'Config' },
  { name: 'settings', label: 'Settings', section: 'Config' },
  { name: 'diagnostics', label: 'Diagnostics', section: 'Administration' },
  { name: 'logs', label: 'Logs', section: 'Administration' },
  { name: 'tasks', label: 'Tasks', section: 'Administration' },
  { name: 'help', label: 'Help' }
];
export const SECTIONS: Section[] = ['Operations', 'Config', 'Administration'];
export const ROOT_PAGES = PAGES.filter(page => !page.parent && !page.hidden);
export const SETTINGS_PAGES = PAGES.filter(page => page.parent === 'settings');
export const routeName = (page: string) => `c-cluster-explorer-snm-${ page }`;
