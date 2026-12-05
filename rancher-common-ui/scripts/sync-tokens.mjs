// Regenerates src/common-ui-tokens.css from @cormier-solutions-llc/ui-tokens (Common.UI).
// Usage: node scripts/sync-tokens.mjs [path/to/ui-tokens/dist/tokens.mjs]
// The package lives on GitHub Packages, so it is not a build dependency: the generated
// file is committed and the build never needs registry credentials.
import { writeFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
const root = fileURLToPath(new URL('../', import.meta.url));
const source = process.argv[2] ? resolve(process.argv[2]) : resolve(root, 'node_modules/@cormier-solutions-llc/ui-tokens/dist/tokens.mjs');
const { tokens } = await import(pathToFileURL(source).href);
const manifest = JSON.parse(await (await import('node:fs/promises')).readFile(resolve(source, '../../package.json'), 'utf8'));
// Only the roles a Rancher plugin needs. Names keep the Common.UI role with an rcui-cui- prefix,
// because Rancher already defines --border, --link and friends on the host page.
const roles = ['bg-canvas', 'bg-surface', 'bg-subtle', 'bg-muted', 'bg-hover', 'bg-selected', 'bg-accent', 'bg-accent-hover', 'text-strong', 'text', 'text-muted', 'text-subtle', 'text-link', 'text-on-accent', 'border-subtle', 'border', 'border-strong', 'focus-ring', 'success-bg', 'success-border', 'success-text', 'warning-bg', 'warning-border', 'warning-text', 'danger-bg', 'danger-border', 'danger-text', 'info-bg', 'info-border', 'info-text'];
const scale = ['space-1', 'space-2', 'space-3', 'space-4', 'space-5', 'space-6', 'radius-xs', 'radius-sm', 'radius-md', 'text-2xs', 'text-xs', 'text-sm', 'text-base', 'control-h-sm', 'control-h-md'];
const light = tokens.modes.light.resolved, dark = tokens.modes.dark.resolved;
for (const role of roles) if (!light[role] || !dark[role]) throw new Error(`ui-tokens ${manifest.version} has no ${role} role`);
const lines = [
  `/* Generated from ${manifest.name} ${manifest.version} by scripts/sync-tokens.mjs. Do not edit. */`,
  '/* Fallbacks only: inside Rancher the host theme variables win (see .rcui-surface in theme.css). */',
  `.rcui-surface{--rcui-tokens-version:"${manifest.version}";${[
    ...roles.map(role => `--rcui-cui-${role}:light-dark(${light[role]},${dark[role]})`),
    ...scale.map(name => `--rcui-cui-${name}:${tokens.scale[name]}`)
  ].join(';')}}`
];
await writeFile(resolve(root, 'src/common-ui-tokens.css'), lines.join('\n') + '\n');
console.log(`Wrote src/common-ui-tokens.css from ${manifest.name} ${manifest.version}`);
