import { readFile, realpath, writeFile, rename } from 'node:fs/promises';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import { authoritativeReader } from './authoritative-dns.mjs';

const zone = 'cormierconsulting.io';
const recordName = 'ddns_edge';
const edgeHost = `${recordName}.${zone}`;
const recordsUrl = `https://api.godaddy.com/v3/domains/zones/${zone}/dns-records`;
const ipServices = ['https://api.ipify.org', 'https://checkip.amazonaws.com'];
const validTtl = ttl => Number.isInteger(ttl) && ttl >= 600 && ttl <= 86400;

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

export async function reconcile({ token, dryRun = true, fetcher = fetch, log = console.log,
  pause = ms => new Promise(resolve => setTimeout(resolve, ms)), stateStore,
  now = Date.now, forceApiRetry = false, dnsReader }) {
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
  const correct = records => records.A.length === 1 && records.A[0].data === ip && records.CNAME.length === 0;
  if (correct(await read(edgeHost))) {
    log(`Completed public DNS verification: ${edgeHost} A ${ip}; zero GoDaddy requests`);
    return [];
  }
  const observed = await read(edgeHost, { conflicts: true });
  if (correct(observed)) {
    log(`Completed public DNS verification: ${edgeHost} A ${ip}; zero GoDaddy requests`);
    return [];
  }
  if (observed.CNAME.length || observed.A.length > 1 || observed.conflicts?.length) {
    throw new Error(`Conflicting DNS records at shared edge ${edgeHost}`);
  }
  const ttl = observed.A[0]?.ttl ?? 600;
  if (!validTtl(ttl)) throw new Error(`Unexpected authoritative TTL for ${edgeHost}`);
  const plan = { name: recordName, type: 'A', data: ip, ttl };
  log(`PLAN ${edgeHost}: A ${ip}; ttl=${ttl}`);
  if (dryRun) {
    log('Completed dry run: 1 change; zero GoDaddy requests');
    return [plan];
  }
  if (!validPat(token)) throw new Error('GoDaddy Domains v3 requires a Personal Access Token');
  if (!forceApiRetry && state.blockedUntil > now()) {
    throw new Error(`Public DNS needs updating; GoDaddy quota cooldown until ${new Date(state.blockedUntil).toISOString()}; zero GoDaddy requests`);
  }
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/json', 'Content-Type': 'application/json' };
  async function goDaddy(method, url, body) {
    const response = await request(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) throw new Error(`GoDaddy v3 ${method} for ${edgeHost} returned HTTP ${response.status}`);
    return response;
  }
  const query = new URLSearchParams({ name: recordName, pageSize: '100' });
  const response = await goDaddy('GET', `${recordsUrl}?${query}`);
  const body = await response.json().catch(() => null);
  if (!Array.isArray(body?.items) || (body.links !== undefined && !Array.isArray(body.links)) ||
    body.items.length > 1 || body.links?.some(link => link?.rel === 'next')) {
    throw new Error(`Conflicting or invalid GoDaddy v3 records for ${edgeHost}`);
  }
  const [previous] = body.items;
  if (body.items.length && (previous?.name !== recordName || previous.type !== 'A' ||
    typeof previous.data !== 'string' || isIP(previous.data) !== 4 || !validTtl(previous.ttl) ||
    typeof previous.recordId !== 'string' || !previous.recordId)) {
    throw new Error(`Conflicting or invalid GoDaddy v3 records for ${edgeHost}`);
  }
  const fresh = await read(edgeHost, { conflicts: true });
  if (correct(fresh)) {
    log(`Completed public DNS verification: ${edgeHost} A ${ip}; zero GoDaddy writes`);
    return [];
  }
  if (JSON.stringify(fresh) !== JSON.stringify(observed) || previous?.data !== observed.A[0]?.data) {
    throw new Error(`DNS changed during reconciliation or GoDaddy v3 disagrees for ${edgeHost}; retry with a fresh plan`);
  }
  await save({ edgeRecovery: { recordedAt: new Date(now()).toISOString(), previous: previous ?? null } });
  const url = previous ? `${recordsUrl}/${encodeURIComponent(previous.recordId)}` : recordsUrl;
  await goDaddy(previous ? 'PUT' : 'POST', url, { ...plan, ttl: previous?.ttl ?? ttl });
  for (let attempt = 0; attempt < 6; attempt++) {
    if (correct(await read(edgeHost))) {
      await save({ blockedUntil: 0 });
      log(`Completed reconciliation: ${edgeHost} A ${ip}; ${apiReads} GoDaddy v3 reads, ${apiWrites} writes`);
      return [plan];
    }
    if (attempt < 5) await pause(2000);
  }
  throw new Error(`Authoritative DNS verification pending for ${edgeHost}`);
}

// ConfigMap mounts are symlinks; compare resolved paths so the Job runs the CLI.
if (process.argv[1] && import.meta.url === pathToFileURL(await realpath(process.argv[1])).href) {
  try {
    const dryRun = process.env.DRY_RUN !== 'false';
    const token = dryRun ? undefined : (await readFile(process.env.TOKEN_FILE ?? '/credentials/token', 'utf8')).trim();
    await reconcile({ token,
      dryRun,
      stateStore: dryRun ? undefined : fileState(process.env.STATE_FILE ?? '/state/godaddy-v3-quota.json'),
      forceApiRetry: process.env.FORCE_API_RETRY === 'true' });
  } catch (error) {
    // Credential values and upstream response bodies must never enter logs.
    const message = error instanceof SyntaxError ? 'Invalid DDNS recovery state JSON' :
      error.code ? 'Could not read updater configuration' : error.message;
    console.error(`ERROR: ${message}`);
    process.exitCode = 1;
  }
}
