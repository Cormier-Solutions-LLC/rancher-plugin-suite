import { randomUUID } from 'node:crypto';
import { readFile, realpath, writeFile, rename } from 'node:fs/promises';
import { get } from 'node:https';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import { authoritativeReader } from './authoritative-dns.mjs';

const zone = 'cormierconsulting.io';
const recordName = 'ddns_edge';
const edgeHost = `${recordName}.${zone}`;
const contaboName = 'contabo_edge';
const contaboHost = `${contaboName}.${zone}`;
const contaboAddress = '217.77.1.70';
const rancherHost = `rancher.${zone}`;
const appReadiness = new Map([
  [`access.${zone}`, { path: '/health/ready', field: 'status', ready: 'ready' }],
  [`licensing.${zone}`, { path: '/health/ready', field: 'status', ready: 'ready' }],
  [`vault.${zone}`, { path: '/health/ready', field: 'ready', ready: true }],
  [`invoicing.${zone}`, { path: '/api/health/ready', field: 'status', ready: 'ok' }],
  [`ui.${zone}`, { path: '/health/ready', field: 'ok', ready: true }],
]);
const contaboApps = [...appReadiness.keys()];
const recordsUrl = `https://api.godaddy.com/v3/domains/zones/${zone}/dns-records`;
const ipServices = ['https://api.ipify.org', 'https://checkip.amazonaws.com'];
const validTtl = ttl => Number.isInteger(ttl) && ttl >= 600 && ttl <= 86400;
const occupied = records => records.A.length || records.CNAME.length || records.conflicts?.length;

export const validPat = token => typeof token === 'string' && /^[A-Za-z0-9._~+/-]+=*$/.test(token);

export function fileState(path) {
  return {
    async read() {
      try {
        const value = JSON.parse(await readFile(path, 'utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value) ||
          (value.blockedUntil !== undefined && !Number.isFinite(value.blockedUntil))) throw new Error('Invalid DDNS quota state');
        return value;
      } catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
    },
    async write(value) {
      const temporary = `${path}.${process.pid}.tmp`;
      await writeFile(temporary, JSON.stringify(value), { mode: 0o600 });
      await rename(temporary, path);
    },
  };
}

export function publicIPv4(value) {
  if (isIP(value) !== 4) return false;
  const [a, b, c] = value.split('.').map(Number);
  return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && (b === 168 || b === 0 || (b === 88 && c === 99))) ||
    (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) ||
    (a === 203 && b === 0 && c === 113));
}

function configuredHosts(hosts) {
  const validLabel = label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label);
  if (!Array.isArray(hosts) || hosts.length > 100 || hosts.some(host => typeof host !== 'string' ||
    host.length > 253 || !host.endsWith(`.${zone}`) || !host.split('.').every(validLabel))) {
    throw new Error('Invalid public edge hostname list');
  }
  return [...new Set(hosts)].sort();
}

export function probeOrigin(host, ip, requestGet = get) {
  const rancher = host === rancherHost;
  const readiness = appReadiness.get(host);
  if (!rancher && !readiness) return Promise.resolve(false);
  return new Promise(resolve => {
    const request = requestGet({
      hostname: ip, servername: host, headers: { Host: host },
      path: rancher ? '/ping' : readiness.path, signal: AbortSignal.timeout(8000),
    }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        resolve(false);
        return;
      }
      let body = '';
      response.setEncoding('utf8');
      response.on('data', chunk => {
        body += chunk;
        if (body.length > (rancher ? 16 : 4096)) {
          resolve(false);
          response.destroy();
        }
      });
      response.on('end', () => {
        if (rancher) {
          resolve(body.trim() === 'pong');
          return;
        }
        try {
          resolve(JSON.parse(body)?.[readiness.field] === readiness.ready);
        } catch {
          resolve(false);
        }
      });
      response.on('error', () => resolve(false));
    });
    request.on('error', () => resolve(false));
  });
}

export async function reconcile({ hosts = [], token, dryRun = true, fetcher = fetch, log = console.log,
  pause = ms => new Promise(resolve => setTimeout(resolve, ms)), stateStore,
  now = Date.now, forceApiRetry = false, dnsReader, contaboMode = 'off', checkOrigin = probeOrigin }) {
  if (!['off', 'migrate', 'contabo', 'home'].includes(contaboMode)) throw new Error('Invalid Contabo DNS mode');
  const names = configuredHosts(hosts).filter(host => contaboMode === 'off' || !contaboApps.includes(host));
  let state = stateStore ? await stateStore.read() : {};
  const save = async patch => { state = { ...state, ...patch }; if (stateStore) await stateStore.write(state); };
  let apiReads = 0, apiWrites = 0;
  async function request(url, options = {}) {
    const { hostname, pathname } = new URL(url);
    const method = options.method ?? 'GET';
    // Replan after an ambiguous POST instead of replaying it.
    const attempts = method === 'POST' ? 1 : 3;
    for (let attempt = 0; attempt < attempts; attempt++) {
      let response;
      try {
        if (hostname === 'api.godaddy.com') {
          if (method === 'GET') apiReads++;
          else apiWrites++;
          log(`GoDaddy v3 request ${apiReads + apiWrites}: ${method} ${pathname}`);
        }
        response = await fetcher(url, { ...options, redirect: 'error', signal: AbortSignal.timeout(15000) });
      } catch (error) {
        if (attempt + 1 < attempts) { await pause(1000 * (attempt + 1)); continue; }
        const code = error?.cause?.code;
        const safeCode = typeof code === 'string' && /^[A-Z_0-9]{1,50}$/.test(code) ? ` (${code})` : '';
        throw new Error(`DNS updater network request failed for ${hostname}${safeCode}`);
      }
      if (hostname === 'api.godaddy.com' && response.status === 429) {
        const body = await response.clone().json().catch(() => ({}));
        const code = body?.name ?? body?.code;
        if (code === 'QUOTA_EXCEEDED' && /month/i.test(body?.message ?? '')) {
          const nextMonth = new Date(now());
          const blockedUntil = Math.min(now() + 86400000,
            Date.UTC(nextMonth.getUTCFullYear(), nextMonth.getUTCMonth() + 1, 1));
          await save({ blockedUntil });
          throw new Error('GoDaddy monthly API quota exhausted (QUOTA_EXCEEDED); restore account quota');
        }
      }
      if ((response.status === 429 || response.status >= 500) && attempt + 1 < attempts) {
        const delay = Number(response.headers.get('retry-after'));
        await pause(Number.isFinite(delay) && delay > 0 ? Math.min(delay, 10) * 1000 : (attempt + 1) * 2000);
        continue;
      }
      return response;
    }
  }
  const addresses = await Promise.all(ipServices.map(async url => {
    const response = await request(url);
    if (!response.ok) throw new Error(`Public IPv4 lookup returned HTTP ${response.status}`);
    const ip = (await response.text()).trim();
    if (!publicIPv4(ip)) throw new Error('Public IPv4 lookup returned a non-public or invalid address');
    return ip;
  }));
  if (addresses[0] !== addresses[1]) throw new Error('Public IPv4 services disagree; refusing DNS changes');
  const ip = addresses[0];
  const read = dnsReader ?? await authoritativeReader({ zone, request, publicIPv4 });
  function requireApiAccess() {
    if (!validPat(token)) throw new Error('GoDaddy Domains v3 requires a Personal Access Token');
    if (!forceApiRetry && state.blockedUntil > now()) {
      throw new Error(`Public DNS needs updating; GoDaddy quota cooldown until ${new Date(state.blockedUntil).toISOString()}; zero GoDaddy requests`);
    }
  }
  async function goDaddy(method, url, host, body) {
    const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' };
    if (method !== 'GET') headers['Idempotency-Key'] = randomUUID();
    const response = await request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) throw new Error(`GoDaddy v3 ${method} for ${host} returned HTTP ${response.status}`);
    return response;
  }
  async function listRecords(name, host) {
    const query = new URLSearchParams({ name, pageSize: '100' });
    const response = await goDaddy('GET', `${recordsUrl}?${query}`, host);
    const body = await response.json().catch(() => null);
    if (!Array.isArray(body?.items) || (body.links !== undefined && !Array.isArray(body.links)) ||
      body.items.some(record => record?.name !== name)) {
      throw new Error(`Conflicting or invalid GoDaddy v3 records for ${host}`);
    }
    return { items: body.items, more: body.links?.some(link => link?.rel === 'next') };
  }
  async function verify(host, correct) {
    for (let attempt = 0; attempt < 6; attempt++) {
      if (correct(await read(host))) return;
      if (attempt < 5) await pause(2000);
    }
    throw new Error(`Authoritative DNS verification pending for ${host}`);
  }
  async function reconcileSharedAddress(recordName, edgeHost, ip, recoveryKey, requireOrigin = async () => {}) {
    const correct = records => records.A.length === 1 && records.A[0].data === ip && records.CNAME.length === 0;
    if (correct(await read(edgeHost))) return;
    const observed = await read(edgeHost, { conflicts: true });
    if (correct(observed)) return;
    if (observed.CNAME.length || observed.A.length > 1 || observed.conflicts?.length) {
      throw new Error(`Conflicting DNS records at shared edge ${edgeHost}`);
    }
    const ttl = observed.A[0]?.ttl ?? 600;
    if (!validTtl(ttl)) throw new Error(`Unexpected authoritative TTL for ${edgeHost}`);
    const plan = { name: recordName, type: 'A', data: ip, ttl };
    await requireOrigin();
    log(`PLAN ${edgeHost}: A ${ip}; ttl=${ttl}`);
    if (dryRun) return plan;

    requireApiAccess();
    const { items, more } = await listRecords(recordName, edgeHost);
    const [previous] = items;
    if (more || items.length > 1 || (previous && (previous.type !== 'A' ||
      typeof previous.data !== 'string' || isIP(previous.data) !== 4 || !validTtl(previous.ttl) ||
      typeof previous.recordId !== 'string' || !previous.recordId))) {
      throw new Error(`Conflicting or invalid GoDaddy v3 records for ${edgeHost}`);
    }
    const fresh = await read(edgeHost, { conflicts: true });
    if (correct(fresh)) return;
    if (JSON.stringify(fresh) !== JSON.stringify(observed) || previous?.data !== observed.A[0]?.data) {
      throw new Error(`DNS changed during reconciliation or GoDaddy v3 disagrees for ${edgeHost}; retry with a fresh plan`);
    }
    await save({ [recoveryKey]: { recordedAt: new Date(now()).toISOString(), previous: previous ?? null } });
    const url = previous ? `${recordsUrl}/${encodeURIComponent(previous.recordId)}` : recordsUrl;
    await goDaddy(previous ? 'PUT' : 'POST', url, edgeHost, { ...plan, ttl: previous?.ttl ?? ttl });
    await verify(edgeHost, correct);
    log(`UPDATED ${edgeHost}: A ${ip}; verified through authoritative DNS`);
    return plan;
  }

  const changes = [];
  const addressChange = await reconcileSharedAddress(recordName, edgeHost, ip, 'edgeRecovery');
  if (addressChange) changes.push(addressChange);
  const publicRecords = await Promise.all(names.map(host => read(host)));
  for (const [index, host] of names.entries()) {
    if (occupied(publicRecords[index]) || occupied(await read(host, { conflicts: true }))) continue;
    const name = host.slice(0, -(zone.length + 1));
    const plan = { name, type: 'CNAME', data: `${edgeHost}.`, ttl: 600 };
    log(`PLAN ${host}: CNAME ${edgeHost}; ttl=${plan.ttl}`);
    if (!dryRun) {
      requireApiAccess();
      const { items, more } = await listRecords(name, host);
      if (items.length || more) {
        log(`Preserved existing GoDaddy records for ${host}`);
        continue;
      }
      await goDaddy('POST', recordsUrl, host, plan);
      await verify(host, records => records.CNAME.length === 1 && records.CNAME[0].data === edgeHost && !records.A.length);
      log(`CREATED ${host}: CNAME ${edgeHost}; verified through authoritative DNS`);
    }
    changes.push(plan);
  }
  if (contaboMode !== 'off') {
    const destination = contaboMode === 'home' ? ip : contaboAddress;
    const requireOrigin = async () => {
      const targets = [rancherHost, ...contaboApps];
      const ready = await Promise.all(targets.map(host => checkOrigin(host, destination)));
      const failed = targets.filter((_, index) => !ready[index]);
      if (failed.length) throw new Error(`Contabo DNS route held: HTTPS readiness failed for ${failed.join(', ')}`);
    };
    const isAlias = (records, target) => records.CNAME.length === 1 &&
      records.CNAME[0].data === target && !records.A.length && !records.conflicts?.length;
    const observed = await Promise.all(contaboApps.map(host => read(host, { conflicts: true })));
    for (const [index, host] of contaboApps.entries()) {
      if (isAlias(observed[index], contaboHost)) continue;
      if (contaboMode !== 'migrate' || !isAlias(observed[index], edgeHost)) {
        throw new Error(`Contabo DNS route held: unexpected alias for ${host}`);
      }
    }
    if (contaboMode === 'migrate') await requireOrigin();
    const change = await reconcileSharedAddress(contaboName, contaboHost, destination, 'contaboEdgeRecovery',
      contaboMode === 'migrate' ? undefined : requireOrigin);
    if (change) changes.push(change);
    if (contaboMode === 'migrate') for (const [index, host] of contaboApps.entries()) {
      if (isAlias(observed[index], contaboHost)) continue;
      const name = host.slice(0, -(zone.length + 1));
      const plan = { name, type: 'CNAME', data: `${contaboHost}.`, ttl: 600 };
      log(`PLAN ${host}: CNAME ${contaboHost}; ttl=${plan.ttl}`);
      if (!dryRun) {
        requireApiAccess();
        const { items, more } = await listRecords(name, host);
        const [previous] = items;
        if (more || items.length !== 1 || previous.type !== 'CNAME' ||
          typeof previous.data !== 'string' || previous.data.toLowerCase().replace(/\.$/, '') !== edgeHost ||
          !validTtl(previous.ttl) || typeof previous.recordId !== 'string' || !previous.recordId ||
          !isAlias(await read(host, { conflicts: true }), edgeHost)) {
          throw new Error(`DNS changed during migration or GoDaddy disagrees for ${host}`);
        }
        const recovery = state.contaboAliasRecovery ?? {};
        if (!recovery[host]) await save({ contaboAliasRecovery: { ...recovery, [host]: previous } });
        await goDaddy('PUT', `${recordsUrl}/${encodeURIComponent(previous.recordId)}`, host, plan);
        await verify(host, records => isAlias(records, contaboHost));
        log(`UPDATED ${host}: CNAME ${contaboHost}; verified through authoritative DNS`);
      }
      changes.push(plan);
    }
  }
  if (dryRun && changes.length) log(`Completed dry run: ${changes.length} planned changes; zero GoDaddy requests`);
  else if (apiReads || apiWrites) {
    if (apiWrites && state.blockedUntil) await save({ blockedUntil: 0 });
    log(`Completed reconciliation: ${edgeHost} A ${ip}; ${apiReads} GoDaddy v3 reads, ${apiWrites} writes`);
  } else log(`Completed public DNS verification: ${edgeHost} A ${ip}; checked ${names.length} configured hostnames; zero GoDaddy requests`);
  return changes;
}

// ConfigMap mounts are symlinks; compare resolved paths so the Job runs the CLI.
if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href) {
  try {
    const dryRun = process.env.DRY_RUN !== 'false';
    const hosts = JSON.parse(await readFile(process.env.HOSTS_FILE ?? '/hosts/public-hosts.json', 'utf8'));
    const token = dryRun ? undefined : (await readFile(process.env.TOKEN_FILE ?? '/credentials/token', 'utf8')).trim();
    await reconcile({ hosts, token,
      dryRun,
      stateStore: dryRun ? undefined : fileState(process.env.STATE_FILE ?? '/state/godaddy-v3-quota.json'),
      contaboMode: process.env.CONTABO_DNS_MODE,
      forceApiRetry: process.env.FORCE_API_RETRY === 'true' });
  } catch (error) {
    // Credential values and upstream response bodies must never enter logs.
    const message = error instanceof SyntaxError ? 'Invalid DDNS configuration or recovery state JSON' :
      error.code ? 'Could not read updater configuration' : error.message;
    console.error(`ERROR: ${message}`);
    process.exitCode = 1;
  }
}
