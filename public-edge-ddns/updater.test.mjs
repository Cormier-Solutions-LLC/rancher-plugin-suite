import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { reconcile, publicIPv4, fileState, probeOrigin } from './updater.mjs';
import { authoritativeReader } from './authoritative-dns.mjs';

const zone = 'cormierconsulting.io';
const edge = 'ddns_edge.cormierconsulting.io';
const app = 'cutaway.cormierconsulting.io';
const ip = '24.162.104.154';
const oldIp = '68.203.6.96';
const collection = '/v3/domains/zones/cormierconsulting.io/dns-records';
const token = 'synthetic-pat';
const address = (data = ip, ttl = 600) => ({ data, ttl });
const record = (A = [], CNAME = [], conflicts = []) => ({ A, CNAME, conflicts });
const providerA = (data, ttl) => ({ name: 'ddns_edge', type: 'A', data, ttl, recordId: 'edge-record' });

function fixture(records = record([address()]), initialState = {}, aliases = {}) {
  const calls = [], logs = [], queried = [];
  let saved = structuredClone(initialState);
  const stateStore = { read: async () => structuredClone(saved), write: async value => { saved = structuredClone(value); } };
  const fetcher = async (url, options = {}) => {
    if (url === 'https://api.ipify.org' || url === 'https://checkip.amazonaws.com') return new Response(ip);
    const request = new URL(url);
    const { method } = options;
    const body = options.body ? JSON.parse(options.body) : null;
    assert.equal(request.hostname, 'api.godaddy.com');
    assert.equal(options.headers.Authorization, 'Bearer synthetic-pat');
    assert.equal(options.redirect, 'error');
    calls.push({ url, method, body });
    if (method === 'GET') {
      assert.equal(request.pathname, collection);
      const name = request.searchParams.get('name');
      if (name === 'ddns_edge') return Response.json({ items: records.A.map(({ data, ttl }) => providerA(data, ttl)), links: [] });
      const existing = aliases[`${name}.${zone}`] ?? record();
      return Response.json({ items: ['A', 'CNAME'].flatMap(type => existing[type].map(entry => ({ ...entry, name, type }))) });
    }
    assert.ok(options.headers['Idempotency-Key']);
    if (body.name !== 'ddns_edge') {
      assert.equal(method, 'POST');
      assert.equal(request.pathname, collection);
      assert.equal(body.type, 'CNAME');
      assert.equal(body.data, edge + '.');
      aliases[`${body.name}.${zone}`] = record([], [address(edge, body.ttl)]);
      return new Response(null, { status: 201 });
    }
    assert.equal(body.name, 'ddns_edge');
    assert.equal(body.type, 'A');
    if (method === 'POST') assert.equal(request.pathname, collection);
    else {
      assert.equal(method, 'PUT');
      assert.equal(request.pathname, collection + '/edge-record');
    }
    records.A = [address(body.data, body.ttl)];
    return new Response(null, { status: method === 'POST' ? 201 : 200 });
  };
  return { records, aliases, calls, logs, queried, saved: () => saved, options: {
    token, dryRun: false, fetcher,
    dnsReader: async host => {
      queried.push(host);
      return structuredClone(host === edge ? records : aliases[host] ?? record());
    },
    stateStore, pause: async () => {}, log: message => logs.push(message), now: () => Date.UTC(2026, 10, 25),
  } };
}

const contaboEdge = 'contabo_edge.' + zone;
const contaboIp = '217.77.1.70';
const contaboApps = ['access', 'licensing', 'vault', 'invoicing', 'ui'];

function contaboFixture(target) {
  const records = {
    ddns_edge: providerA(ip, 600),
    contabo_edge: { name: 'contabo_edge', type: 'A', data: contaboIp, ttl: 600, recordId: 'contabo-edge' },
    ...Object.fromEntries(contaboApps.map(name =>
      [name, { name, type: 'CNAME', data: target + '.', ttl: 3600, recordId: name }])),
  };
  const writes = [], probes = [];
  let state = {};
  const dnsReader = async host => {
    const prior = records[host.slice(0, -(zone.length + 1))];
    if (!prior) return record();
    const entry = address(prior.data.replace(/\.$/, ''), prior.ttl);
    return prior.type === 'A' ? record([entry]) : record([], [entry]);
  };
  const fetcher = async (url, options) => {
    const endpoint = new URL(url);
    if (endpoint.hostname !== 'api.godaddy.com') return new Response(ip);
    if (options.method === 'GET') return Response.json({ items: [records[endpoint.searchParams.get('name')]] });
    assert.equal(options.method, 'PUT');
    const replacement = JSON.parse(options.body);
    const prior = records[replacement.name];
    assert.equal(endpoint.pathname, collection + '/' + prior.recordId);
    writes.push(replacement);
    records[replacement.name] = { ...replacement, recordId: prior.recordId };
    return new Response(null, { status: 200 });
  };
  const checkOrigin = async (host, destination) => { probes.push({ host, destination }); return true; };
  return { writes, probes, records, state: () => state, options: {
    token, dryRun: false, dnsReader, fetcher, checkOrigin, log: () => {},
    pause: async () => {}, stateStore: { read: async () => state, write: async saved => { state = saved; } },
  } };
}

test('default mode preserves Contabo and application DNS', async () => {
  const f = contaboFixture(edge);
  await reconcile(f.options);
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.probes, []);
});

test('Contabo migration verifies each origin, rewrites five aliases once, and preserves rollback data', async () => {
  const f = contaboFixture(edge);
  await reconcile({ ...f.options, contaboMode: 'migrate' });
  assert.deepEqual(f.writes.map(write => write.name), contaboApps);
  assert.ok(f.writes.every(write => write.type === 'CNAME' && write.data === contaboEdge + '.'));
  assert.equal(f.probes.length, 6);
  assert.ok(f.probes.every(probe => probe.destination === contaboIp));
  assert.equal(f.state().contaboAliasRecovery['vault.' + zone].ttl, 3600);
  await reconcile({ ...f.options, contaboMode: 'migrate' });
  assert.equal(f.writes.length, 5);
});

test('a promoted home origin replaces only the Contabo address, and recovery returns it to Contabo', async () => {
  const f = contaboFixture(contaboEdge);
  await reconcile({ ...f.options, contaboMode: 'home' });
  assert.deepEqual(f.writes, [{ name: 'contabo_edge', type: 'A', data: ip, ttl: 600 }]);
  assert.equal(f.state().contaboEdgeRecovery.previous.data, contaboIp);
  assert.ok(f.probes.some(probe => probe.host === 'rancher.' + zone && probe.destination === ip));
  await reconcile({ ...f.options, contaboMode: 'contabo' });
  assert.equal(f.writes[1].data, contaboIp);
});

test('failed destination readiness and unrelated aliases stop the shared route change', async () => {
  const f = contaboFixture(contaboEdge);
  await assert.rejects(reconcile({ ...f.options, contaboMode: 'home',
    checkOrigin: async host => host !== 'rancher.' + zone }), /readiness failed.*rancher/);
  assert.deepEqual(f.writes, []);
  f.records.vault.data = 'third-party.example.net.';
  await assert.rejects(reconcile({ ...f.options, contaboMode: 'migrate' }), /unexpected alias.*vault/);
  assert.deepEqual(f.writes, []);
});

function probeResponse(statusCode, body, inspect = () => {}) {
  return (options, callback) => {
    inspect(options);
    const response = Readable.from([body]);
    response.statusCode = statusCode;
    callback(response);
    return new EventEmitter();
  };
}

test('Contabo HTTPS probes use each application readiness contract and preserve TLS hostname', async () => {
  const cases = [
    ['rancher', '/ping', 'pong\n'],
    ['access', '/health/ready', '{"status":"ready"}'],
    ['licensing', '/health/ready', '{"status":"ready"}'],
    ['vault', '/health/ready', '{"ready":true}'],
    ['invoicing', '/api/health/ready', '{"status":"ok"}'],
    ['ui', '/health/ready', '{"ok":true}'],
  ];
  for (const [label, path, body] of cases) {
    const host = `${label}.${zone}`;
    const get = probeResponse(200, body, options => {
      assert.equal(options.hostname, contaboIp);
      assert.equal(options.servername, host);
      assert.equal(options.headers.Host, host);
      assert.equal(options.path, path);
    });
    assert.equal(await probeOrigin(host, contaboIp, get), true, host);
  }
});

test('Contabo HTTPS probes reject fallback HTML and unsuccessful readiness bodies', async () => {
  const host = `invoicing.${zone}`;
  for (const body of ['<html>Fallback page</html>', '{"status":"starting"}', '{"status":true}', 'null', ' '.repeat(4097)]) {
    assert.equal(await probeOrigin(host, contaboIp, probeResponse(200, body)), false);
  }
  assert.equal(await probeOrigin(host, contaboIp, probeResponse(503, '{"status":"ok"}')), false);
});

test('rejects private, reserved, malformed and IPv6 addresses', () => {
  for (const value of ['10.0.0.1', '192.168.1.1', '172.16.1.1', '100.64.1.1', '127.0.0.1', '169.254.1.1',
    '198.51.100.1', '203.0.113.1', '224.0.0.1', '255.255.255.255', '1.2.3.999', '::1']) assert.equal(publicIPv4(value), false);
  assert.equal(publicIPv4(ip), true);
});

test('an up-to-date shared A record makes zero GoDaddy requests', async () => {
  const f = fixture();
  assert.deepEqual(await reconcile(f.options), []);
  assert.deepEqual(f.queried, [edge]);
  assert.equal(f.calls.length, 0);
  assert.match(f.logs.at(-1), /zero GoDaddy requests/);
});

test('WAN changes update only the shared A record and preserve existing recovery snapshots', async () => {
  const recovery = { records: [{ host: app, previous: ['prior alias'] }] };
  const f = fixture(record([address(oldIp, 1200)]), { recovery }, { [app]: record([], [address(edge)]) });
  await reconcile({ ...f.options, hosts: [app], zone: 'example.net', edgeHost: app });
  assert.deepEqual(f.calls.map(call => call.method), ['GET', 'PUT']);
  assert.equal(new URL(f.calls[0].url).searchParams.get('name'), 'ddns_edge');
  assert.deepEqual(f.calls[1].body, { name: 'ddns_edge', type: 'A', data: ip, ttl: 1200 });
  assert.deepEqual(f.saved().edgeRecovery.previous, providerA(oldIp, 1200));
  assert.deepEqual(f.saved().recovery, recovery);
});

test('creates a missing configured CNAME and preserves existing application records', async () => {
  const existing = {
    ['alias.' + zone]: record([], [address('proofing.' + zone)]),
    ['address.' + zone]: record([address(oldIp)]),
    ['text.' + zone]: record([], [], ['TXT']),
  };
  const f = fixture(undefined, undefined, structuredClone(existing));
  await reconcile({ ...f.options, hosts: [...Object.keys(existing), app, app] });
  assert.deepEqual(f.calls.map(call => call.method), ['GET', 'POST']);
  assert.equal(new URL(f.calls[0].url).searchParams.get('name'), 'cutaway');
  assert.deepEqual(f.calls[1].body, { name: 'cutaway', type: 'CNAME', data: edge + '.', ttl: 600 });
  assert.deepEqual(f.aliases, { ...existing, [app]: record([], [address(edge)]) });
});

test('verifies a new shared A record before creating aliases', async () => {
  const f = fixture(record());
  await reconcile({ ...f.options, hosts: [app] });
  assert.deepEqual(f.calls.map(({ method, body }) => [method, body?.type]), [
    ['GET', undefined], ['POST', 'A'], ['GET', undefined], ['POST', 'CNAME'],
  ]);
  assert.deepEqual(f.queried.slice(0, 4), [edge, edge, edge, edge]);
});

test('a provider-only record prevents CNAME creation at an apparently vacant owner', async () => {
  const f = fixture();
  const original = f.options.fetcher;
  f.options.fetcher = (url, options) => {
    if (new URL(url).searchParams.get('name') === 'cutaway') {
      assert.equal(options.method, 'GET');
      return Response.json({ items: [{ name: 'cutaway', type: 'SRV' }] });
    }
    return original(url, options);
  };
  assert.deepEqual(await reconcile({ ...f.options, hosts: [app] }), []);
  assert.equal(f.calls.length, 0);
  assert.ok(f.logs.some(line => line.includes('Preserved existing GoDaddy records')));
});

test('preview plans missing aliases without an API request and rejects out-of-zone names', async () => {
  const f = fixture();
  const plans = await reconcile({ ...f.options, hosts: [app], dryRun: true, token: undefined });
  assert.deepEqual(plans, [{ name: 'cutaway', type: 'CNAME', data: edge + '.', ttl: 600 }]);
  await assert.rejects(reconcile({ ...f.options, hosts: ['outside.example', edge] }), /Invalid public edge hostname list/);
  assert.equal(f.calls.length, 0);
});

test('creates only the shared A record when it is missing', async () => {
  const f = fixture(record());
  await reconcile(f.options);
  assert.deepEqual(f.calls.map(call => call.method), ['GET', 'POST']);
  assert.deepEqual(f.calls[1].body, { name: 'ddns_edge', type: 'A', data: ip, ttl: 600 });
  assert.equal(f.saved().edgeRecovery.previous, null);
});

test('dry run requires no token and leaves the provider and recovery state untouched', async () => {
  const f = fixture(record());
  assert.equal((await reconcile({ ...f.options, dryRun: true, token: undefined })).length, 1);
  assert.equal(f.calls.length, 0);
  assert.deepEqual(f.saved(), {});
});

test('refuses DNS conflicts at the shared owner', async () => {
  for (const records of [record([], [address(app)]), record([address(), address(oldIp)]), record([], [], ['TXT'])]) {
    const f = fixture(records);
    await assert.rejects(reconcile(f.options), /Conflicting DNS/);
    assert.equal(f.calls.length, 0);
  }
});

test('rejects provider-only conflicts, unexpected owners and additional pages', async () => {
  for (const response of [
    { items: [{ ...providerA(oldIp, 600), type: 'TXT' }] },
    { items: [{ ...providerA(oldIp, 600), name: 'cutaway' }] },
    { items: [providerA(oldIp, 600)], links: [{ rel: 'next' }] },
  ]) {
    const f = fixture(record([address(oldIp)]));
    const original = f.options.fetcher;
    f.options.fetcher = (url, options) => options?.method === 'GET' ? Response.json(response) : original(url, options);
    await assert.rejects(reconcile(f.options), /Conflicting or invalid GoDaddy v3 records/);
    assert.equal(f.calls.length, 0);
  }
});

test('DNS failures or IP lookup disagreement prevent mutation', async () => {
  const f = fixture();
  const original = f.options.fetcher;
  f.options.fetcher = (url, options) => url.includes('amazonaws') ? new Response(oldIp) : original(url, options);
  await assert.rejects(reconcile(f.options), /services disagree/);
  f.options.fetcher = original;
  f.options.dnsReader = async () => { throw new Error('Authoritative DNS servers disagree'); };
  await assert.rejects(reconcile(f.options), /disagree/);
  assert.equal(f.calls.length, 0);
});

test('monthly quota persists cooldown while preview remains API-free', async () => {
  const f = fixture(record()), original = f.options.fetcher;
  let attempts = 0;
  f.options.fetcher = (url, options) => {
    if (!url.includes('godaddy')) return original(url, options);
    attempts++;
    return Response.json({ name: 'QUOTA_EXCEEDED', message: 'monthly quota exceeded' }, { status: 429 });
  };
  await assert.rejects(reconcile(f.options), /monthly API quota/);
  await assert.rejects(reconcile(f.options), /cooldown.*zero GoDaddy requests/);
  await reconcile({ ...f.options, dryRun: true });
  assert.equal(attempts, 1);
  await assert.rejects(reconcile({ ...f.options, forceApiRetry: true }), /monthly API quota/);
  assert.equal(attempts, 2);
});

test('an ambiguous record creation is checked on the next run before another request', async () => {
  const f = fixture(record()), original = f.options.fetcher;
  f.options.fetcher = async (url, options) => {
    const result = await original(url, options);
    if (options?.method === 'POST') throw new Error('connection reset after write');
    return result;
  };
  await assert.rejects(reconcile(f.options), /network request failed/);
  assert.deepEqual(f.calls.map(call => call.method), ['GET', 'POST']);
  await reconcile(f.options);
  assert.equal(f.calls.length, 2);
});

test('failed DNS read-back is not reported as success', async () => {
  const f = fixture(record()), original = f.options.fetcher;
  f.options.fetcher = (url, options) => options?.method === 'POST' ? new Response(null, { status: 201 }) : original(url, options);
  await assert.rejects(reconcile(f.options), /verification pending/);
});

test('transport failures retry safe requests without exposing credentials', async () => {
  const f = fixture(record()), original = f.options.fetcher;
  let attempts = 0;
  f.options.fetcher = (url, options) => {
    if (url.includes('godaddy') && ++attempts < 3) throw new Error(token);
    return original(url, options);
  };
  await reconcile(f.options);
  assert.equal(attempts, 4);
  assert.ok(f.logs.every(line => !line.includes(token)));
});

test('legacy credentials cannot make an API request', async () => {
  const f = fixture(record());
  await assert.rejects(reconcile({ ...f.options, token: 'legacy:key' }), /requires a Personal Access Token/);
  assert.equal(f.calls.length, 0);
});

test('concurrent changes and provider disagreement prevent writes', async () => {
  const f = fixture(record([address(oldIp)])), originalReader = f.options.dnsReader;
  f.options.dnsReader = async (host, options) => {
    if (f.queried.length === 2) f.records.A = [address('70.123.72.236')];
    return originalReader(host, options);
  };
  await assert.rejects(reconcile(f.options), /DNS changed during reconciliation/);
  assert.deepEqual(f.calls.map(call => call.method), ['GET']);
  const originalFetcher = f.options.fetcher;
  f.options.dnsReader = originalReader;
  f.options.fetcher = (url, options) => options?.method === 'GET' ?
    Response.json({ items: [providerA(oldIp, 600)] }) : originalFetcher(url, options);
  await assert.rejects(reconcile(f.options), /GoDaddy v3 disagrees/);
  assert.deepEqual(f.calls.map(call => call.method), ['GET']);
});

test('quota state survives reopening the file', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ddns-edge-'));
  try {
    const path = join(directory, 'state.json');
    await fileState(path).write({ blockedUntil: 1234 });
    assert.deepEqual(await fileState(path).read(), { blockedUntil: 1234 });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('authoritative reader bypasses split DNS and does not follow aliases for A records', async () => {
  const servers = [];
  const request = async url => {
    const u = new URL(url), name = u.searchParams.get('name'), type = Number(u.searchParams.get('type'));
    const data = type === 2 ? ['ns71.domaincontrol.com.', 'ns72.domaincontrol.com.'] : [name.includes('71') ? '8.8.8.8' : '1.1.1.1'];
    return Response.json({ Status: 0, Answer: data.map(value => ({ name, type, data: value })) });
  };
  const read = await authoritativeReader({ zone, request, publicIPv4, resolverFactory: () => ({
    setServers: value => servers.push(value), resolveCname: async () => [edge + '.'],
    resolve4: async () => { throw new Error('must not follow aliases'); },
  }) });
  assert.deepEqual((await read(app)).CNAME, [address(edge)]); assert.equal(servers.length, 2);
});
test('authoritative reader refuses conflicting delegation before contacting DNS servers', async () => {
  const request = async url => Response.json({ Status: 0, Answer: [{ name: zone, type: 2,
    data: url.includes('cloudflare') ? 'ns71.domaincontrol.com' : 'ns72.domaincontrol.com' }] });
  await assert.rejects(authoritativeReader({ zone, request, publicIPv4, resolverFactory: () => {
    throw new Error('must not construct DNS clients');
  } }), /disagree/);
});
test('authoritative reader refuses private nameserver IP addresses', async () => {
  const request = async url => {
    const u = new URL(url), name = u.searchParams.get('name'), type = Number(u.searchParams.get('type'));
    return Response.json({ Status: 0, Answer: (type === 2 ? ['ns71.domaincontrol.com', 'ns72.domaincontrol.com'] : ['10.0.0.1'])
      .map(data => ({ name, type, data })) });
  };
  await assert.rejects(authoritativeReader({ zone, request, publicIPv4 }), /Invalid authoritative/);
});
