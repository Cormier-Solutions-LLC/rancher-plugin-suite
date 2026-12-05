import {hasDnsSourceCatalog, isDnsSourceCatalogIndex} from '../../live-management/dns-source-backup.mjs';
import {localRequestAllowed, requestUrl} from '../../preview-data/local-http.mjs';
import {bridgeSnapshot} from '../../live-management/dns-bridge-snapshot.mjs';
import {authorizeSnapshot, isSnapshotApi} from '../../live-management/snapshot-access.mjs';
import { estimateSnapshotStorage } from '../pkg/dns-manager/snapshot-feature/config/storage-estimate.mjs';
import { secretBackupStatus } from '../pkg/dns-manager/snapshot-feature/config/snapshot-secrets.mjs';
import http from 'node:http';
import {createTaskStore, taskRoute} from '../../live-management/snapshot-tasks.mjs';
import {scheduleSecretStore, validSchedulePassword} from '../../preview-data/schedule-secrets.mjs';
import {freshDnsSnapshot} from '../../preview-data/fresh-dns-source.mjs';
import {captureDnsForRancher} from '../../live-management/rancher-dns-capture.mjs';
import {rancherCredentialRecovery} from '../../live-management/rancher-credential-recovery.mjs';
import {installedDnsCredentialRecovery} from '../../live-management/installed-dns-credential-recovery.mjs';
import {rancherDnsSourceTest} from '../../live-management/rancher-dns-source-test.mjs';
import {rancherDnsSourceManagement} from '../../live-management/rancher-dns-source-management.mjs';
import {installedDnsSourceManagement} from '../../live-management/installed-dns-source-management.mjs';
import { mkdir, readdir, readFile, rename, open, unlink, stat, statfs, realpath } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { manifestYaml, snapshotManifests } from '../pkg/dns-manager/snapshot-feature/config/manifest-yaml.mjs';
import { coverageEntries } from '../pkg/dns-manager/snapshot-feature/config/snapshot-coverage.mjs';
import { mergeInPriorityOrder } from '../pkg/dns-manager/snapshot-feature/config/snapshot-merge.mjs';
import { mergeSnapshots, cleanupCandidates } from '../pkg/dns-manager/snapshot-feature/config/snapshot-items.mjs';
import { encodeBackup, decodeBackup, passwordStrength, containsSecretValues, withoutSecretValues } from '../pkg/dns-manager/snapshot-feature/config/backup-zip.mjs';
const previewMode = process.env.SNAPSHOT_PREVIEW_MOCK_DATA === 'true';
const freshCapture = !previewMode && process.env.SNAPSHOT_FRESH_DNS === 'true';
const authorizationRequired = 'Review and re-enable the protected schedule with a current Rancher session.';
const staticRoot = resolve(process.env.STATIC_DIR || '/app/public');
const snapshotRoot = resolve(process.env.SNAPSHOT_DIR || '/var/lib/dns-manager/snapshots');
await mkdir(snapshotRoot, { recursive: true, mode: 0o700 });
async function snapshotUsedBytes(){
 const files=(await Promise.all((await readdir(snapshotRoot)).map(name=>stat(resolve(snapshotRoot,name))))).reduce((sum,s)=>sum+(s.isFile()?s.size:0),0);
 let privateBytes=0;for(const name of ['credential-recovery','source-operations'])try{const directory=resolve(snapshotRoot,name);privateBytes+=(await Promise.all((await readdir(directory)).map(file=>stat(resolve(directory,file))))).reduce((sum,s)=>sum+(s.isFile()?s.size:0),0);}catch(e){if(e.code!=='ENOENT')throw e;}return files+privateBytes;
}
const send = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }); res.end(JSON.stringify(data)); };
const validId = id => /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id);
const metadata = snapshot => ({ coverage: coverageEntries(snapshot.current).filter(entry=>!entry.incomplete).map(entry => ({ id:entry.id, createdAt:snapshot.current?.itemSources?.[entry.id]?.createdAt || snapshot.createdAt, digest:createHash('sha256').update(entry.value).digest('hex') })), generation: snapshot.generation || 'Manual', scope: snapshot.scope || snapshot.current?.snapshotScope || { label: `Port Configuration: ${snapshot.current?.configuration?.name || 'Affected Configuration'}` }, sourceUpdatedAt: snapshot.sourceUpdatedAt || snapshot.createdAt, id: snapshot.id, createdAt: snapshot.createdAt, name: snapshot.current?.configuration?.name || 'Configuration snapshot', publications: snapshot.current?.localPublications?.length || 0, services: snapshot.current?.observedServiceReferences?.length || 0, routeIds: (snapshot.current?.observedRoutes || []).map(route => `${route.kind}/${route.namespace}/${route.name}`), namespaces: [...new Set([...snapshotManifests(snapshot.current).map(resource => resource.metadata?.namespace || ''), ...(snapshot.current?.observedServiceReferences || []).map(service => service.namespace || ''), ...(snapshot.current?.localPublications || []).map(publication => publication.namespace || '')])].sort(), manifests: snapshotManifests(snapshot.current).length });
async function writeAtomic(path, text) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  const handle = await open(temporary, 'wx', 0o600);
  try {
    try { await handle.writeFile(text); await handle.sync(); } finally { await handle.close(); }
    await rename(temporary, path);
  } catch (error) { await unlink(temporary).catch(() => {}); throw error; }
}
let saveQueue = Promise.resolve();
function serializeVolumeWrite(work){const next=saveQueue.then(work);saveQueue=next.catch(()=>{});return next;}
function saveSnapshot(current, scopeKey, generation = 'Manual', sourceUpdatedAt = new Date().toISOString(), password = '', passwordSecret = null) {
  const write = saveQueue.then(() => saveSnapshotFile(current, scopeKey, generation, sourceUpdatedAt, password, passwordSecret));
  saveQueue = write.catch(() => {});
  return write;
}
async function saveSnapshotFile(current, scopeKey, generation, sourceUpdatedAt, password, passwordSecret) {
      validateSource(current, !!password);
      current = {...current,secretBackup:{...current.secretBackup,...secretBackupStatus(snapshotManifests(current),current.snapshotScope?.issuerSecretNamespace,current.credentialReferences)}};
      const snapshot = { format: 'DNS Manager configuration snapshot', schemaVersion: 1, id: randomUUID(), createdAt: new Date().toISOString(), scopeKey: scopeKey, includesSecretValues: snapshotManifests(current).some(resource=>resource.kind==='Secret'&&(resource.data!==undefined||resource.stringData!==undefined)), includesApplicationData: false, generation, scope: current.snapshotScope || { label: `Port Configuration: ${current.configuration?.name || 'Affected Configuration'}` }, sourceUpdatedAt, current };
      const bytes = await encodeBackup(snapshot, password);
      await decodeBackup(bytes, password); // Verify recoverability before committing the archive.
      if (password) {
        let rejected = false;
        try { await decodeBackup(bytes, password + '-incorrect'); } catch { rejected = true; }
        if (!rejected) throw new Error('Backup encryption verification failed.');
      }
      const info = { ...metadata({ ...snapshot, current: withoutSecretValues(snapshot.current) }), encrypted: !!password, ...(hasDnsSourceCatalog(snapshot.current) && {restrictedSourceCatalog: true}), ...(passwordSecret?{passwordSecret}:{}), archiveFormat: 'zip', sizeBytes: bytes.byteLength };
      const capturedSecretIds = new Set(snapshotManifests(snapshot.current).filter(resource => resource.kind==='Secret' && (resource.data!==undefined || resource.stringData!==undefined)).map(resource=>`resource/v1/Secret/${resource.metadata.namespace}/${resource.metadata.name}`));
      info.coverage = info.coverage.filter(entry=>!entry.id.startsWith('resource/v1/Secret/'));
      for (const id of capturedSecretIds) info.coverage.push({id, capturedValues:true, createdAt:snapshot.createdAt});
      info.namespaces = [...new Set([snapshot.current.configuration,...(snapshot.current.relatedConfigurations||[])].filter(Boolean).map(config=>config.namespace||'').concat(info.namespaces))];
      const indexBytes = Buffer.from(JSON.stringify(info));
      const space = await statfs(snapshotRoot);
      const used = await snapshotUsedBytes();
      const quota = Number(process.env.SNAPSHOT_STORAGE_LIMIT_BYTES) || Infinity;
      if (bytes.byteLength + indexBytes.byteLength > Math.min(space.bavail * space.bsize, quota - used)) throw Object.assign(new Error('Snapshot storage quota exhausted.'), { status: 507 });
      await writeAtomic(resolve(snapshotRoot, `${snapshot.id}.zip`), bytes);
      try { await writeAtomic(resolve(snapshotRoot, `${snapshot.id}.meta.json`), indexBytes); }
      catch (error) { await unlink(resolve(snapshotRoot, `${snapshot.id}.zip`)); throw error; }
  return snapshot;
}
function validateSource(current, encrypted = false) {
  if(containsSecretValues(current) && !encrypted)throw new Error('Secret values require encrypted ZIP storage; plaintext backup is blocked.');
  const visit = value => {
    if (!value || typeof value !== 'object') return;
    if (value.kind === 'Secret' && (value.apiVersion !== 'v1' || !value.metadata?.name || !value.metadata?.namespace || Object.values(value.data || {}).some(data => typeof data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)) || Object.values(value.stringData || {}).some(data => typeof data !== 'string'))) throw new Error('Invalid Secret backup manifest.');
    Object.values(value).forEach(visit);
  };
  visit(current);
  manifestYaml(current);
}
const passwordSecrets=scheduleSecretStore(snapshotRoot,'dns-snapshot-password');
const schedulePath = resolve(snapshotRoot, 'schedule.json');
let schedule = { enabled: false, interval: 1, unit: 'days', nextRun: null, lastRun: null, lastError: '', current: null, sourceUpdatedAt: null };
try { schedule = { ...schedule, ...JSON.parse(await readFile(schedulePath, 'utf8')) }; } catch (error) { if (error.code !== 'ENOENT') throw error; }
// A vaulted ZIP password is not a credential for the Rancher session.
let credentialSession;
const reauthorizationRequired = () => Object.assign(new Error(authorizationRequired), {code: 'SCHEDULE_REAUTHORIZATION_REQUIRED'});
const mustReauthorize = error => ['SCHEDULE_REAUTHORIZATION_REQUIRED','DNS_CAPTURE_ACCESS_DENIED','RECOVERY_ACCESS_DENIED','SNAPSHOT_ACCESS_DENIED'].includes(error.code) && error.status !== 503;
if (schedule.enabled && schedule.includeSecrets && !previewMode) {
  schedule.enabled = false;
  schedule.nextRun = null;
  schedule.lastError = authorizationRequired;
} else if (schedule.enabled && !schedule.approvedBy && !previewMode) {
  schedule.enabled = false;
  schedule.nextRun = null;
  schedule.lastError = 'Review and re-enable this saved policy with an authorized Rancher session.';
}
const nextRun = (from, interval, unit) => {
  const date = new Date(from);
  if (unit === 'months') {
    const day = date.getUTCDate(); date.setUTCDate(1); date.setUTCMonth(date.getUTCMonth() + interval);
    const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate(); date.setUTCDate(Math.min(day, end));
  } else date.setTime(date.getTime() + interval * ({ minutes: 60000, hours: 3600000, days: 86400000, weeks: 604800000 })[unit]);
  return date.toISOString();
};
const scheduleInfo = () => ({ ...schedule, approvedBy: undefined, credentialCaptureAuthorizedBy: undefined, credentialCaptureAuthorizedAt: undefined, current: undefined, sourceArchive:undefined, passwordSecret:undefined, hasPassword:!!schedule.passwordSecret, scope: schedule.current?.snapshotScope || null, hasSource: !!schedule.current });
async function freshForRequest(current,includeSecrets,req){
 if(!freshCapture)return {current,observedAt:new Date().toISOString()};
 return includeSecrets?captureDnsForRancher(current,{headers:req.headers}):freshDnsSnapshot(current);
}
let scheduleQueue = Promise.resolve();
function withSchedule(action) {
  const result = scheduleQueue.then(action);
  scheduleQueue = result.catch(() => {});
  return result;
}
let running = false;
async function runScheduled() {
  if (!previewMode && schedule.includeSecrets && (!freshCapture || !credentialSession))
    throw reauthorizationRequired();
  if (running || !schedule.current) throw new Error('Snapshot source is unavailable or already running.');
  running = true;
  try {
    const password=schedule.passwordSecret?await passwordSecrets.get(schedule.passwordSecret):'';
    let current=schedule.sourceArchive?(await decodeBackup(await readFile(resolve(snapshotRoot,schedule.sourceArchive)),password)).current:schedule.current;
    let observedAt=schedule.sourceUpdatedAt;
    if (freshCapture) {
      if (schedule.includeSecrets) {
        const session = await authorizeSnapshot({headers: credentialSession, method: 'PUT', manager: 'dns', stateName: process.env.SNAPSHOT_DNS_STATE_CONFIGMAP});
        if (session.userId !== schedule.approvedBy) throw reauthorizationRequired();
      }
      const fresh = schedule.includeSecrets
        ? await captureDnsForRancher(current, {headers: credentialSession, expectedUserId: schedule.approvedBy})
        : await freshDnsSnapshot(current);
      current = fresh.current;
      observedAt = fresh.observedAt;
    }
    const snapshot = await saveSnapshot(current, JSON.stringify(withoutSecretValues(current)), 'Automatic', observedAt,password,schedule.passwordSecret);
    schedule.lastRun = snapshot.createdAt; schedule.lastError = '';
    schedule.nextRun = schedule.enabled ? nextRun(Date.now(), schedule.interval, schedule.unit) : null;
    await writeAtomic(schedulePath, JSON.stringify(schedule, null, 2)); return snapshot;
  } finally { running = false; }
}
const tick = async () => {
  if ((!schedule.approvedBy && !previewMode) || !schedule.enabled || running || !schedule.nextRun || Date.parse(schedule.nextRun) > Date.now()) return;
  try { await runScheduled(); } catch (error) {
    if (!previewMode && schedule.includeSecrets && mustReauthorize(error)) {
      credentialSession = undefined;
      schedule.enabled = false;
      schedule.nextRun = null;
      schedule.lastError = authorizationRequired;
      try { await writeAtomic(schedulePath, JSON.stringify(schedule, null, 2)); } catch {}
      return;
    }
    schedule.lastError = error.code==='FRESH_SOURCE_UNAVAILABLE'?'Automatic snapshot source is stale or unavailable. Check the Windows bridge and capture permissions.':error.status===503?'Automatic snapshot failed. Check password Secret storage and permissions.':'Automatic snapshot failed. Check persistent storage.'; schedule.nextRun = new Date(Date.now() + 60000).toISOString(); try { await writeAtomic(schedulePath, JSON.stringify(schedule, null, 2)); } catch {} }
};
let tickPending = false;
setInterval(() => {
  if (tickPending || !schedule.enabled || !schedule.nextRun || Date.parse(schedule.nextRun) > Date.now() ||
      (!schedule.approvedBy && !previewMode)) return;
  tickPending = true;
  void withSchedule(tick).finally(() => { tickPending = false; });
}, 1000).unref();
const cleanupPath=resolve(snapshotRoot,'cleanup.json');
let cleanup={enabled:false,interval:1,unit:'days',retention:30,retentionUnit:'days',nextRun:null,lastRun:null,lastDeleted:0,lastError:''};
try{cleanup={...cleanup,...JSON.parse(await readFile(cleanupPath,'utf8'))};}catch(error){if(error.code!=='ENOENT')throw error;}
if (cleanup.enabled && !cleanup.approvedBy && !previewMode) {
  cleanup.enabled = false;
  cleanup.nextRun = null;
  cleanup.lastError = 'Review and re-enable this saved policy with an authorized Rancher session.';
}
async function snapshotIndex(id) {
  if (!validId(id)) throw Object.assign(new Error('Invalid snapshot reference.'), {status: 400});
  const hasZip = await stat(resolve(snapshotRoot, `${id}.zip`)).then(() => true, error => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  });
  if (hasZip) {
    const info = JSON.parse(await readFile(resolve(snapshotRoot, `${id}.meta.json`), 'utf8'));
    if (info.id !== id) throw new Error('Invalid snapshot index.');
    return info;
  }
  const path = resolve(snapshotRoot, `${id}.json`);
  const snapshot = JSON.parse(await readFile(path, 'utf8'));
  const jsonBytes = (await stat(path)).size;
  let yamlBytes = 0;
  try { yamlBytes = (await stat(resolve(snapshotRoot, `${id}.yaml`))).size; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  return {...metadata(snapshot), restrictedSourceCatalog: hasDnsSourceCatalog(snapshot.current), sizeBytes: jsonBytes + yamlBytes, jsonBytes, yamlBytes};
}
async function mayReadSnapshot(index, session) {
  return !isDnsSourceCatalogIndex(index) || await session?.canReadDnsSourceCatalog() === true;
}
async function requireSnapshotAccess(id, session) {
  if (!await mayReadSnapshot(await snapshotIndex(id), session))
    throw Object.assign(new Error('Snapshot not found.'), {code: 'ENOENT'});
}
async function loadSharedSnapshot(id, session, password) {
  await requireSnapshotAccess(id, session);
  return loadSnapshot(id, password);
}
async function listSnapshots(session) {
  const ids = new Set((await readdir(snapshotRoot)).map(file => file.replace(/(?:\.meta)?\.json$/, '')).filter(validId));
  const list = [];
  for (const id of ids) {
    let index;
    try { index = await snapshotIndex(id); }
    catch (error) { if (error.code === 'ENOENT') continue; throw error; }
    if (await mayReadSnapshot(index, session)) {
      const {restrictedSourceCatalog, ...info} = index;
      list.push(info);
    }
  }
  return list.sort((a,b) => b.createdAt.localeCompare(a.createdAt));
}
async function removeSnapshots(ids){for(const id of ids){if(!validId(id))throw new Error('Invalid snapshot reference.');for(const extension of ['meta.json','zip','json','yaml'])try{await unlink(resolve(snapshotRoot,`${id}.${extension}`));}catch(error){if(error.code!=='ENOENT')throw error;}}}
// Bulk snapshot deletion runs as a background task (Common.UI 0.5.0): the request returns the task at once.
const tasks=createTaskStore({root:snapshotRoot,handlers:{'snapshots.delete':id=>removeSnapshots([id])}});
await tasks.init();
async function readSmallJson(req){if(!req.headers['content-type']?.startsWith('application/json'))throw Object.assign(new Error('Use JSON.'),{status:415});let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>4096)throw Object.assign(new Error('Request too large.'),{status:413});chunks.push(chunk);}try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Object.assign(new Error('Invalid JSON.'),{status:400});}}
async function loadSnapshot(id, password = '') {
  if (!validId(id)) throw new Error('Invalid snapshot reference.');
  try {
    return await decodeBackup(await readFile(resolve(snapshotRoot, `${id}.zip`)), password);
  }
  catch (error) { if (error.code !== 'ENOENT') throw Object.assign(error, { status: 422 }); return JSON.parse(await readFile(resolve(snapshotRoot, `${id}.json`), 'utf8')); }
}
let cleaning=false;
async function runCleanup(){if(cleaning)throw new Error('Cleanup already running.');cleaning=true;try{const list=await listSnapshots();const candidates=cleanupCandidates(list,{retention:cleanup.retention,unit:cleanup.retentionUnit});await removeSnapshots(candidates.map(record=>record.id));cleanup.lastRun=new Date().toISOString();cleanup.lastDeleted=candidates.length;cleanup.lastError='';cleanup.nextRun=cleanup.enabled?nextRun(Date.now(),cleanup.interval,cleanup.unit):null;await writeAtomic(cleanupPath,JSON.stringify(cleanup,null,2));return cleanup;}finally{cleaning=false;}}
setInterval(()=>{if((previewMode||cleanup.approvedBy)&&cleanup.enabled&&!cleaning&&cleanup.nextRun&&Date.parse(cleanup.nextRun)<=Date.now())void runCleanup().catch(()=>{cleanup.lastError='Cleanup failed. Check persistent storage.';cleanup.nextRun=new Date(Date.now()+60000).toISOString();void writeAtomic(cleanupPath,JSON.stringify(cleanup,null,2)).catch(()=>{});});},1000).unref();
function trustedOrigin(req){if(previewMode)return localRequestAllowed(req, Number(process.env.SNAPSHOT_PREVIEW_UI_PORT));const origin=new URL(req.headers.origin);return process.env.SNAPSHOT_ALLOWED_ORIGIN ? origin.origin===process.env.SNAPSHOT_ALLOWED_ORIGIN : origin.host===req.headers.host;}
const credentialApi=rancherCredentialRecovery({getRecovery:freshCapture?installedDnsCredentialRecovery({snapshotRoot,loadSnapshot,volumeUsedBytes:snapshotUsedBytes}):async()=>{throw Object.assign(new Error('Installed DNS recovery is unavailable.'),{status:503});},onDiagnostic:event=>console.warn(JSON.stringify({event:'dns-credential-recovery',...event}))});
const sourceTestApi=rancherDnsSourceTest({pins:{bindingUid:process.env.DNS_SOURCE_BINDINGS_UID,bindingDigest:process.env.DNS_SOURCE_BINDINGS_SHA256}});
const sourceManagementApi=rancherDnsSourceManagement({getContext:freshCapture?installedDnsSourceManagement({snapshotRoot,loadSnapshot,volumeUsedBytes:snapshotUsedBytes,serializeVolumeWrite}):async()=>{throw Object.assign(new Error('Installed source management is unavailable.'),{status:503});},saveBackup:current=>saveSnapshot(current,'sources/catalog/'+current.snapshotScope.catalogUid,'Manual',new Date().toISOString())});
http.createServer(async (req, res) => {
  try {
    if (previewMode && !localRequestAllowed(req, Number(process.env.SNAPSHOT_PREVIEW_UI_PORT)))
      return send(res, 403, {error: 'This preview is only available on its local address.'});
    const url = requestUrl(req.url);
    if (!url) return send(res, 400, {error: 'Invalid request target.'});
    if (url.pathname.startsWith('/api/') && (req.headers['sec-fetch-site']==='cross-site' || req.headers.origin && !trustedOrigin(req))) return send(res,403,{error:'Same-origin request required.'});
    if(url.pathname==='/api/sources/test-connection'){
      if(!freshCapture)return send(res,503,{error:'Installed DNS source testing is unavailable.'});
      if(req.method!=='POST')return send(res,405,{error:'Use POST for source testing.'});
      if(!req.headers['content-type']?.startsWith('application/json'))return send(res,415,{error:'Use JSON.'});
      const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>8192)return send(res,413,{error:'Source test request exceeds its limit.'});chunks.push(chunk);}
      let input;try{input=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(res,400,{error:'Invalid JSON.'});}
      const result=await sourceTestApi({method:req.method,headers:req.headers,input});return send(res,result.status,result.body);
    }
    if(url.pathname.startsWith('/api/sources/')){
      if(req.method!=='POST')return send(res,405,{error:'Use POST for source management.'});
      if(url.search)return send(res,400,{error:'Source actions do not accept URL options.'});
      if(!req.headers['content-type']?.startsWith('application/json'))return send(res,415,{error:'Use JSON.'});
      const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>65536)return send(res,413,{error:'Source management request exceeds its limit.'});chunks.push(chunk);}
      let input;try{input=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(res,400,{error:'Invalid JSON.'});}
      const result=await sourceManagementApi({path:url.pathname,method:req.method,headers:req.headers,input});return send(res,result.status,result.body);
    }
    if(url.pathname.startsWith('/api/credential-recovery/')){
      if(req.method!=='POST')return send(res,405,{error:'Use POST for credential restore actions.'});
      if(!req.headers['content-type']?.startsWith('application/json'))return send(res,415,{error:'Use JSON.'});
      const chunks=[];let size=0;for await(const chunk of req){size+=chunk.length;if(size>16384)return send(res,413,{error:'Credential restore request exceeds its limit.'});chunks.push(chunk);}
      let input;try{input=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(res,400,{error:'Invalid JSON.'});}
      const result=await credentialApi({path:url.pathname,method:req.method,headers:req.headers,input});return send(res,result.status,result.body);
    }
    if (url.pathname === '/healthz') return send(res, 200, {healthy: true});
    if (url.pathname === '/api/snapshot-bridge-verify' && req.method === 'POST') {
      if (previewMode) return send(res, 404, {error: 'API endpoint unavailable.'});
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (size > 2048) return send(res, 413, {error: 'Request too large.'});
        chunks.push(chunk);
      }
      let input;
      try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
      catch { return send(res, 400, {error: 'Invalid verification request.'}); }
      return send(res, 200, await bridgeSnapshot(input, {loadSnapshot}));
    }
    const snapshotSession = isSnapshotApi(url.pathname) && !previewMode
      ? await authorizeSnapshot({headers: req.headers, method: req.method, manager: 'dns', stateName: process.env.SNAPSHOT_DNS_STATE_CONFIGMAP})
      : null;
    if (await taskRoute({store:tasks,url,method:req.method,owner:previewMode?null:snapshotSession?.userId??'',readJson:()=>readSmallJson(req),send:(status,body)=>send(res,status,body)})) return;
    if (url.pathname === '/api/snapshot-storage' && req.method === 'GET') {
      const [space,records]=await Promise.all([statfs(await realpath(snapshotRoot)),listSnapshots(snapshotSession)]);
      const mockCapacity=!Number(process.env.SNAPSHOT_STORAGE_LIMIT_BYTES)&&previewMode;
      const quotaBytes=Number(process.env.SNAPSHOT_STORAGE_LIMIT_BYTES)||(mockCapacity?1073741824:null);
      const usedBytes=await snapshotUsedBytes();
      const filesystemAvailableBytes=space.bavail*space.bsize;
      const availableBytes=quotaBytes?Math.max(0,Math.min(filesystemAvailableBytes,quotaBytes-usedBytes)):filesystemAvailableBytes;
      const largestSnapshotBytes=records.filter(record=>record.archiveFormat==='zip').reduce((largest,record)=>Math.max(largest,record.sizeBytes),0);
      const totalBytes=Math.min(space.blocks*space.bsize,quotaBytes||Infinity);
      return send(res,200,{totalBytes,availableBytes,quotaBytes,usedBytes,filesystemAvailableBytes,largestSnapshotBytes,mockCapacity,effectiveAvailableBytes:quotaBytes?availableBytes:null,effectiveTotalBytes:quotaBytes?totalBytes:null,...(quotaBytes?estimateSnapshotStorage(availableBytes,largestSnapshotBytes,schedule):{capacity:null,runOutAt:null,reason:'Snapshot storage quota is unknown. Configure SNAPSHOT_STORAGE_LIMIT_BYTES to estimate writable capacity.'}),measuredAt:new Date().toISOString(),estimateBasis:'Largest complete ZIP; saved schedule; before cleanup or other disk usage',scheduleEnabled:schedule.enabled});
    }
    if (url.pathname === '/api/snapshot-schedule' && req.method === 'GET') return send(res, 200, scheduleInfo());
    if (['/api/snapshot-schedule', '/api/snapshot-schedule/run', '/api/snapshot-source'].includes(url.pathname) && ['PUT', 'POST'].includes(req.method)) {
      if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Use JSON.' });
      if (req.headers.origin && !trustedOrigin(req) || req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, { error: 'Snapshot writes require the same origin.' });
      let size = 0; const chunks = [];
      for await (const chunk of req) { size += chunk.length; if (size > 2 * 1024 * 1024) return send(res, 413, { error: 'Snapshot source exceeds the 2 MiB limit.' }); chunks.push(chunk); }
      let input; try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, { error: 'Invalid JSON.' }); }
      if (input.includeSecrets !== undefined && typeof input.includeSecrets !== 'boolean')
        return send(res, 400, {error: 'Choose whether to include Secrets.'});
      if (input.password !== undefined && input.password !== '' && !validSchedulePassword(input.password))
        return send(res, 400, {error: 'Schedule passwords must be no more than 512 UTF-8 bytes.'});
      if (input.current) {
        if (typeof input.current !== 'object' || Array.isArray(input.current)) return send(res, 400, { error: 'Invalid snapshot source.' });
        try { validateSource(input.current, !!input.password || url.pathname==='/api/snapshot-source' && !!schedule.passwordSecret); } catch { return send(res, 400, { error: 'Invalid backup manifests or Secret values.' }); }
      }
      return await withSchedule(async () => {
        const updatingSettings = url.pathname === '/api/snapshot-schedule';
        const protectedCapture = !!((updatingSettings ? input.includeSecrets : undefined) ?? schedule.includeSecrets);
        const editingSource = url.pathname === '/api/snapshot-source';
        if (!previewMode && protectedCapture && (updatingSettings && input.enabled || editingSource) &&
            (!freshCapture || editingSource && (!credentialSession || snapshotSession.userId !== schedule.approvedBy)))
          return send(res, 403, {error: authorizationRequired});
        if (freshCapture && (updatingSettings && input.enabled || editingSource))
          await freshForRequest(input.current || schedule.current, protectedCapture, req);
        const previousSource=schedule.sourceArchive;let candidate={...schedule, approvedBy: snapshotSession?.userId};
        delete candidate.credentialCaptureAuthorizedBy;
        delete candidate.credentialCaptureAuthorizedAt;
        let nextPasswordSecret=candidate.passwordSecret,sourceArchive=candidate.sourceArchive;
        if (updatingSettings) {
          if(input.includeSecrets && !passwordStrength(input.password).acceptable)return send(res,400,{error:'Including Secrets requires a strong password.'});
          if (typeof input.enabled !== 'boolean' || !Number.isInteger(input.interval) || input.interval < 1 || input.interval > 365 || !['minutes', 'hours', 'days', 'weeks', 'months'].includes(input.unit)) return send(res, 400, { error: 'Choose an interval from 1 to 365 and a supported unit.' });
          if (input.enabled && !input.current && !candidate.current) return send(res, 400, { error: 'Choose a configuration scope before enabling.' });
          if(input.includeSecrets!==undefined){nextPasswordSecret=input.includeSecrets?await passwordSecrets.put(input.password, schedule.passwordSecret):null;sourceArchive=null;}
          candidate = { ...candidate, ...(input.includeSecrets!==undefined?{includeSecrets:input.includeSecrets}:{}), passwordSecret:nextPasswordSecret, sourceArchive, enabled: input.enabled, interval: input.interval, unit: input.unit, nextRun: input.enabled ? nextRun(Date.now(), input.interval, input.unit) : null };
        }
        if (url.pathname === '/api/snapshot-schedule/run') {
          if (!input.current) return send(res,400,{error:'Current configuration is required.'});
          if(input.includeSecrets&&!passwordStrength(input.password).acceptable)return send(res,400,{error:'Including Secrets requires a strong password.'});
          const fresh=await freshForRequest(input.current,!!input.includeSecrets,req);
          return send(res,201,await saveSnapshot(fresh.current,JSON.stringify(withoutSecretValues(fresh.current)),'Manual',fresh.observedAt,input.password || ''));
        }
        if (input.current) {
          if(candidate.includeSecrets){
            if(!candidate.passwordSecret)throw new Error('Schedule password Secret is missing.');
            const password=await passwordSecrets.get(candidate.passwordSecret);
            const sourceArchive=`schedule-source-${randomUUID()}.zip`;
            const source={schemaVersion:1,createdAt:new Date().toISOString(),current:input.current};
            await writeAtomic(resolve(snapshotRoot,sourceArchive),await encodeBackup(source,password));
            candidate.sourceArchive=sourceArchive;
          }else candidate.sourceArchive=null;
          candidate.current=withoutSecretValues(input.current);candidate.sourceUpdatedAt=new Date().toISOString();
        }
        if (updatingSettings) candidate.lastError = '';
        await writeAtomic(schedulePath, JSON.stringify(candidate, null, 2));
        const previousPassword = schedule.passwordSecret;
        schedule=candidate;
        if (updatingSettings && !previewMode) {
          credentialSession = candidate.enabled && candidate.includeSecrets
            ? {cookie: req.headers.cookie, origin: req.headers.origin}
            : undefined;
        }
        if (previousPassword && previousPassword !== schedule.passwordSecret)
          await passwordSecrets.retain?.(schedule.passwordSecret).catch(() => {});
        if(previousSource&&previousSource!==schedule.sourceArchive&&/^schedule-source-[0-9a-f-]+\.zip$/.test(previousSource))await unlink(resolve(snapshotRoot,previousSource)).catch(()=>{});
        return send(res, 200, scheduleInfo());
      });
    }
    if(url.pathname==='/api/snapshot-cleanup'&&req.method==='GET')return send(res,200,cleanup);
    if(['/api/snapshot-cleanup','/api/snapshot-cleanup/run','/api/snapshots/merge','/api/snapshots/delete'].includes(url.pathname)&&['PUT','POST'].includes(req.method)){
      if(!req.headers['content-type']?.startsWith('application/json'))return send(res,415,{error:'Use JSON.'});
      if(req.headers.origin&&!trustedOrigin(req)||req.headers['sec-fetch-site']==='cross-site')return send(res,403,{error:'Same-origin request required.'});
      let size=0;const chunks=[];for await(const chunk of req){size+=chunk.length;if(size>2*1024*1024)return send(res,413,{error:'Request too large.'});chunks.push(chunk);}let input;try{input=JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{return send(res,400,{error:'Invalid JSON.'});}
      if(url.pathname.startsWith('/api/snapshot-cleanup')){
        if(url.pathname.endsWith('/run'))return send(res,200,await runCleanup());
        if(typeof input.enabled!=='boolean'||!Number.isInteger(input.interval)||input.interval<1||input.interval>365||!Number.isInteger(input.retention)||input.retention<1||input.retention>365||![input.unit,input.retentionUnit].every(u=>['minutes','hours','days','weeks','months'].includes(u)))return send(res,400,{error:'Invalid cleanup interval or retention.'});
        cleanup={...cleanup,approvedBy:snapshotSession?.userId,enabled:input.enabled,interval:input.interval,unit:input.unit,retention:input.retention,retentionUnit:input.retentionUnit,nextRun:input.enabled?nextRun(Date.now(),input.interval,input.unit):null};await writeAtomic(cleanupPath,JSON.stringify(cleanup,null,2));return send(res,200,cleanup);
      }
      if(!Array.isArray(input.ids)||!input.ids.length||input.ids.length>100||new Set(input.ids).size!==input.ids.length||input.ids.some(id=>!validId(id)))return send(res,400,{error:'Choose valid distinct snapshots.'});
      if(url.pathname.endsWith('/merge')){
        const sources=await Promise.all(input.ids.map(id=>loadSharedSnapshot(id, snapshotSession, input.passwords?.[id] || '')));
        const protectedSources=await Promise.all(input.ids.map(async id=>{try{return JSON.parse(await readFile(resolve(snapshotRoot,`${id}.meta.json`),'utf8')).encrypted===true;}catch(error){if(error.code==='ENOENT')return false;throw error;}}));
        if(protectedSources.some(Boolean)&&!passwordStrength(input.password).acceptable)return send(res,400,{error:'Merging protected sources requires a strong password for the merged backup.'});
        let result;
        if(input.priorityOrder){
          if(!Array.isArray(input.priorityOrder)||input.priorityOrder.length!==input.ids.length||new Set(input.priorityOrder).size!==input.ids.length||input.priorityOrder.some(id=>!input.ids.includes(id)))return send(res,400,{error:'Priority must include every selected snapshot exactly once.'});
          if(input.selectedIds!==undefined&&(!Array.isArray(input.selectedIds)||!input.selectedIds.length||input.selectedIds.some(id=>typeof id!=='string')))return send(res,400,{error:'Select items to include.'});
          try{result=mergeInPriorityOrder(input.priorityOrder.map(id=>sources.find(source=>source.id===id)),input.selectedIds,input.preservedSecrets || []);}catch(error){return send(res,400,{error:error.message});}
          if(result.missing.length)return send(res,400,{error:`Missing required dependencies: ${result.missing.join(', ')}`});
          result.current.mergeOmittedItems=result.omitted;
        }else{
          if(!input.ids.includes(input.authorityId))return send(res,400,{error:'Choose an authoritative snapshot.'});
          result=mergeSnapshots(sources,input.authorityId);
        }
        const snapshot=await saveSnapshot(result.current,JSON.stringify(result.current),'Manual',new Date().toISOString(),input.password || '');return send(res,201,snapshot);
      }
      if(!validId(input.backupId)||input.ids.includes(input.backupId))return send(res,400,{error:'Save a recovery snapshot before deleting originals.'});
      await Promise.all(input.ids.map(id => requireSnapshotAccess(id, snapshotSession)));
      const backup=await loadSharedSnapshot(input.backupId,snapshotSession,input.backupPassword || '');const age=Date.now()-Date.parse(backup.createdAt);
      if(age<0||age>86400000)return send(res,400,{error:'Recovery snapshot must be less than 24 hours old.'});
      if(input.merged&&backup.current?.mergeOmittedItems)return send(res,400,{error:'Keep originals when the merged snapshot excludes items.'});
      if(input.merged&&input.ids.some(id=>!backup.current?.mergedFrom?.includes(id)))return send(res,400,{error:'Merged snapshot does not include the selected originals.'});
      return send(res,202,await tasks.start({kind:'snapshots.delete',label:`Delete ${input.ids.length} ${input.ids.length===1?'snapshot':'snapshots'}`,owner:snapshotSession?.userId,items:input.ids}));
    }
    const unlock = url.pathname.match(/^\/api\/snapshots\/([^/]+)\/unlock$/);
    if (unlock && req.method === 'POST') {
      if (!validId(unlock[1]) || req.headers.origin && !trustedOrigin(req) || req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, { error: 'Invalid same-origin unlock request.' });
      let size = 0; const chunks = [];
      for await (const chunk of req) { size += chunk.length; if (size > 4096) return send(res, 413, { error: 'Unlock request exceeds the limit.' }); chunks.push(chunk); }
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return send(res, 200, await loadSharedSnapshot(unlock[1], snapshotSession, input.password || ''));
    }
    if (url.pathname === '/api/snapshots' && req.method === 'GET') {
      return send(res, 200, { storage: snapshotRoot, snapshots: await listSnapshots(snapshotSession) });
    }
    if (url.pathname === '/api/snapshots' && req.method === 'POST') {
      if (!req.headers['content-type']?.startsWith('application/json')) return send(res, 415, { error: 'Use a JSON snapshot.' });
      if (req.headers.origin && !trustedOrigin(req) || req.headers['sec-fetch-site'] === 'cross-site') return send(res, 403, { error: 'Snapshot writes require the same origin.' });
      let size = 0; const chunks = [];
      for await (const chunk of req) { size += chunk.length; if (size > 2 * 1024 * 1024) return send(res, 413, { error: 'Snapshot exceeds the 2 MiB limit.' }); chunks.push(chunk); }
      let input;
      try { input = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return send(res, 400, { error: 'Invalid JSON snapshot.' }); }
      if (!input.current || typeof input.current !== 'object' || typeof input.scopeKey !== 'string') return send(res, 400, { error: 'Snapshot scope and configuration are required.' });
      try { validateSource(input.current, !!input.password); } catch { return send(res, 400, { error: 'Invalid backup manifests or unprotected Secret values.' }); }
      if(input.includeSecrets!==undefined&&typeof input.includeSecrets!=='boolean')return send(res,400,{error:'Choose whether to include Secrets.'});
      if(input.includeSecrets&&!passwordStrength(input.password).acceptable)return send(res,400,{error:'Including Secrets requires a strong password.'});
      const fresh=input.includeSecrets&&freshCapture?await freshForRequest(input.current,true,req):{current:input.current,observedAt:new Date().toISOString()};
      const snapshot = await saveSnapshot(fresh.current, input.scopeKey, 'Manual', fresh.observedAt, input.password || '');
      return send(res, 201, snapshot);
    }
    if (url.pathname.startsWith('/api/snapshots/') && req.method === 'GET') {
      const zipMatch = url.pathname.match(/^\/api\/snapshots\/([^/]+)\/backup.zip$/);
      if (zipMatch) {
        if (!validId(zipMatch[1])) return send(res, 400, { error: 'Invalid snapshot reference.' });
        await requireSnapshotAccess(zipMatch[1], snapshotSession);
        const bytes = await readFile(resolve(snapshotRoot, `${zipMatch[1]}.zip`));
        res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="dns-manager-backup.zip"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.end(bytes);
      }
      const yamlMatch = url.pathname.match(/^\/api\/snapshots\/([^/]+)\/manifests\.yaml$/);
      if (yamlMatch) {
        if (!validId(yamlMatch[1])) return send(res, 400, { error: 'Invalid snapshot reference.' });
        await requireSnapshotAccess(yamlMatch[1], snapshotSession);
        const bytes = await readFile(resolve(snapshotRoot, `${yamlMatch[1]}.yaml`));
        res.writeHead(200, { 'Content-Type': 'application/yaml; charset=utf-8', 'Content-Disposition': 'attachment; filename="routing-configuration-backup.yaml"', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
        return res.end(bytes);
      }
      const id = url.pathname.slice('/api/snapshots/'.length);
      if (!validId(id)) return send(res, 400, { error: 'Invalid snapshot reference.' });
      return send(res, 200, await loadSharedSnapshot(id, snapshotSession));
    }
    if (url.pathname.startsWith('/api/')) return send(res, 404, { error: 'API endpoint unavailable.' });
    if (!['GET', 'HEAD'].includes(req.method)) return send(res, 405, { error: 'Unsupported method.' });
    let path = resolve(staticRoot, `.${decodeURIComponent(url.pathname)}`);
    if (path !== staticRoot && !path.startsWith(`${staticRoot}${sep}`)) return send(res, 403, { error: 'Invalid asset path.' });
    if (path === staticRoot) path = resolve(staticRoot, 'index.html');
    let bytes;
    try { bytes = await readFile(path); } catch (error) { if (extname(path)) throw error; path = resolve(staticRoot, 'index.html'); bytes = await readFile(path); }
    const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml' };
    res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream', 'Cache-Control': extname(path) === '.html' ? 'no-store' : 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' }); res.end(req.method === 'HEAD' ? undefined : bytes);
  } catch (error) { send(res, error.code === 'ENOENT' ? 404 : error.status || 500, { error: ['SNAPSHOT_ACCESS_DENIED','BRIDGE_SNAPSHOT_DENIED'].includes(error.code)?error.message:error.code==='DNS_CAPTURE_ACCESS_DENIED'?'DNS credential capture requires your Rancher Secret read permissions.':error.code==='FRESH_SOURCE_UNAVAILABLE'?'Fresh DNS observations are unavailable or incompatible with the schedule scope. Check the Windows bridge and capture permissions.':error.code === 'ENOENT' ? 'Snapshot or asset not found.' : error.status === 422 ? 'Encrypted backup requires unlocking with its password.' : error.status === 507 ? 'Snapshot storage quota exhausted.' : error.status===503 ? 'Snapshot password Secret storage is unavailable. Check the backend namespace and service-account Secret permissions.' : 'Unable to save or read the snapshot.' }); }
}).listen(Number(process.env.PORT || 8080), previewMode ? '127.0.0.1' : process.env.HOST || '127.0.0.1', () => process.send?.({ready:true}));
