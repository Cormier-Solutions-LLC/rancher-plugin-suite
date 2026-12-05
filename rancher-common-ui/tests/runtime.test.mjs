import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { runInThisContext } from 'node:vm';
import { JSDOM } from 'jsdom';
import { KEY, compatible, installRuntime } from '../src/registry.mjs';
import { dependencyState, dependencyGate, component } from '../client/index.mjs';

test('independent bundle: load order, compatibility, table behavior, upgrade and uninstall', async () => {
  const dom=new JSDOM('<!doctype html><body><div id="app"></div></body>',{url:'http://localhost/'});
  for(const key of ['document','Node','Element','HTMLElement','SVGElement','Event','CustomEvent','MutationObserver'])globalThis[key]=dom.window[key];
  globalThis.window=dom.window;
  for(const key of ['addEventListener','removeEventListener','dispatchEvent'])globalThis[key]=dom.window[key].bind(dom.window);
  const Vue=await import('@vue/runtime-dom');
  const Gate=dependencyGate(Vue),Grid=component('DataGrid',Vue);
  const app=Vue.createApp({render:()=>Vue.h(Gate,{},()=>Vue.h(Grid,{},()=>[
    Vue.h('thead',[Vue.h('tr',[Vue.h('th','Name'),Vue.h('th','Size'),Vue.h('th','Actions')])]),
    Vue.h('tbody',[Vue.h('tr',[Vue.h('td','Z'),Vue.h('td',{'data-sort':20},'20 KB'),Vue.h('td','Inspect')]),Vue.h('tr',[Vue.h('td','A'),Vue.h('td',{'data-sort':3},'3 KB'),Vue.h('td','Inspect')])])
  ]))});
  app.mount('#app');await Vue.nextTick();assert.match(document.body.textContent,/Common UI plugin required/);
  const {version}=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
  const bundle=await readFile(new URL(`../dist/${version}/plugin/rancher-common-ui-${version}.umd.min.js`,import.meta.url),'utf8');
  runInThisContext(bundle);const hooks=[];globalThis[`rancher-common-ui-${version}`].default({addUninstallHook:hook=>hooks.push(hook)});
  await Vue.nextTick();await Vue.nextTick();assert.equal(dependencyState().ready,true);
  const first=globalThis[KEY];assert.equal(compatible(first),true);assert.equal(document.querySelectorAll('#rancher-common-ui-theme').length,1);
  for(const file of await readdir(new URL('../src/components/',import.meta.url))){if(file.endsWith('.vue'))assert.ok(first.getComponents(Vue)[file.slice(0,-4)],`bundle supplies ${file}`);}
  assert.equal(compatible({...first,version:'1.corrupt'}),false);
  assert.equal(document.querySelectorAll('th .sort-header').length,2,'Actions is not sortable');
  document.querySelectorAll('.sort-header')[1].click();await Vue.nextTick();assert.equal(document.querySelector('tbody tr td').textContent,'A','numeric sort preserves actual numeric values');
  assert.equal(dependencyState({getters:{'uiplugins/ready':true,'uiplugins/plugins':[]}}).ready,false,'disabled or removed plugin blocks consumers');
  const installed={getters:{'uiplugins/ready':true,'uiplugins/plugins':[{name:'rancher-common-ui'}]}};
  assert.equal(dependencyState(installed).ready,true);
  document.body.insertAdjacentHTML('beforeend','<ul><li class="nav-type"><a class="type-link" href="/c/local/explorer/simple-network-manager/overview"><span data-testid="type-count">35</span></a></li><li class="nav-type"><a class="type-link" href="/c/local/explorer/simple-network-manager/pending-rollouts"><span data-testid="type-count">2</span></a></li><li class="nav-type"><a class="type-link" href="/c/local/explorer/workloads/deployments"><span data-testid="type-count">7</span></a></li></ul>');
  let tones={overview:'warning','pending-rollouts':'error'};const nav=first.observeNavigation('simple-network-manager',()=>tones);
  const counts=document.querySelectorAll('[data-testid="type-count"]');assert.ok(counts[0].classList.contains('warning'));assert.ok(counts[1].classList.contains('error'));assert.equal(counts[2].className,'','other Rancher products retain host styling');
  assert.ok(counts[0].closest('li').classList.contains('rcui-nav-after'));assert.ok(counts[1].closest('li').classList.contains('rcui-nav-before'));
  tones={overview:'success','pending-rollouts':''};nav.update();assert.equal(counts[0].classList.contains('warning'),false);assert.ok(counts[0].classList.contains('success'));nav.destroy();
  const UpdatedGrid=Vue.defineComponent({setup(_,ctx){return()=>Vue.h('section',[Vue.h('p','Updated common grid'),Vue.h(first.getComponents(Vue).DataGrid,ctx.attrs,ctx.slots)]);}});
  const next={...first,version:'1.99.0',getComponents:host=>({...first.getComponents(host),DataGrid:UpdatedGrid})};const uninstallNext=installRuntime(globalThis,next);await Vue.nextTick();
  assert.equal(document.querySelector('[data-common-ui-version]').dataset.commonUiVersion,'1.99.0','compatible runtime changes without consumer rebuild');
  assert.match(document.body.textContent,/Updated common grid/,'new presentation comes from the upgraded runtime');
  hooks[0]();assert.equal(globalThis[KEY],next,'old uninstall hook cannot remove a newer runtime');
  uninstallNext();await Vue.nextTick();assert.match(document.body.textContent,/Common UI plugin required/,'uninstall removes business UI');
  globalThis[KEY]={...first,apiVersion:2,version:'2.0.0'};dispatchEvent(new Event('rancher-common-ui:changed'));await Vue.nextTick();assert.match(document.body.textContent,/incompatible/);
  delete globalThis[KEY];app.unmount();dom.window.close();
});

test('manager adapters reference runtime controls and never import factory or shared theme',async()=>{
  for(const folder of ['simple-network-manager-dev/pkg/simple-network-manager/pages','dns-manager-dev/pkg/dns-manager/snapshot-feature/pages']){
    for(const name of ['DataGrid','ActionIcon','CalendarDateInput','SnapshotDateRange','HelpTip','InventoryFilters','PageActions','BackupPassword','PageSummary']){
      const source=await readFile(new URL(`../../${folder}/${name}.vue`,import.meta.url),'utf8');
      assert.match(source,/rancher-common-ui\/client\/index.mjs/);assert.doesNotMatch(source,/<style|\.generated|src\/components/);
    }
  }
});

test('DataGrid: 25-row pages, whole-set search, locked columns, right-locked actions, bulk header; imperative paging',async()=>{
  const dom=new JSDOM('<!doctype html><body><div id="app"></div></body>',{url:'http://localhost/'});
  for(const key of ['document','Node','Element','HTMLElement','SVGElement','Event','CustomEvent','MutationObserver','localStorage'])globalThis[key]=dom.window[key];
  globalThis.window=dom.window;for(const key of ['addEventListener','removeEventListener','dispatchEvent'])globalThis[key]=dom.window[key].bind(dom.window);
  const Vue=await import('@vue/runtime-dom');
  const {version}=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
  runInThisContext(await readFile(new URL(`../dist/${version}/plugin/rancher-common-ui-${version}.umd.min.js`,import.meta.url),'utf8'));
  globalThis[`rancher-common-ui-${version}`].default({addUninstallHook(){}});
  const api=globalThis[KEY];const {DataGrid,LogViewer}=api.getComponents(Vue);
  const selected=Vue.ref(0);let cleared=0;
  const rows=Array.from({length:30},(_,i)=>({id:i+1,name:`record-${String(i+1).padStart(2,'0')}`,note:i===28?'needle':'plain'}));
  const app=Vue.createApp({render:()=>Vue.h(DataGrid,{caption:'Records',selectedCount:selected.value,onClearSelection:()=>{cleared++;selected.value=0;}},{bulk:()=>Vue.h('button',{class:'bulk-delete'},'Delete'),default:()=>[
    Vue.h('thead',[Vue.h('tr',[Vue.h('th',{class:'selection-cell'},[Vue.h('input',{type:'checkbox'})]),Vue.h('th','Name'),Vue.h('th','Note'),Vue.h('th',{class:'actions-column'},'Actions')])]),
    Vue.h('tbody',rows.map(r=>Vue.h('tr',{key:r.id},[Vue.h('td',{class:'selection-cell'},[Vue.h('input',{type:'checkbox'})]),Vue.h('td',r.name),Vue.h('td',r.note),Vue.h('td',{class:'actions-column'},[Vue.h('button',{'aria-label':`Edit ${r.name}`},'E')])])))
  ]})});
  app.mount('#app');await Vue.nextTick();
  const bodyRows=()=>[...document.querySelectorAll('tbody tr')];
  assert.equal(bodyRows().length,25,'never more than 25 rows');
  assert.match(document.querySelector('.rcui-grid-range').textContent,/Rows 1–25 of 30/);
  document.querySelector('[aria-label="Next Page"]').click();await Vue.nextTick();
  assert.equal(bodyRows().length,5);assert.match(document.querySelector('.rcui-pager-page').textContent,/Page 2 of 2/);
  const headers=[...document.querySelectorAll('thead th')];
  assert.ok(headers[0].classList.contains('rcui-pin')&&headers[1].classList.contains('rcui-pin'),'selection and record name are locked left');
  assert.ok(headers.at(-1).classList.contains('rcui-actions-cell'),'actions locked right');
  document.querySelector('.rcui-lock[aria-label="Lock Note Column"]').click();await Vue.nextTick();
  assert.ok(document.querySelectorAll('thead th')[2].classList.contains('rcui-pin'),'user lock pins a column');
  assert.match(localStorage.getItem('rcui-grid-locks:Records'),/Note/,'lock choice is remembered on the device');
  selected.value=2;await Vue.nextTick();
  assert.match(document.querySelector('.rcui-grid-bulk').textContent,/2 Selected.*Delete.*Clear/,'bulk actions in the grid header');
  const search=document.querySelector('.rcui-grid-search-input');search.value='needle';search.dispatchEvent(new dom.window.Event('input'));
  search.dispatchEvent(new dom.window.KeyboardEvent('keydown',{key:'Enter'}));await Vue.nextTick();await Vue.nextTick();
  assert.equal(bodyRows().length,1,'search covers rows on other pages');assert.match(bodyRows()[0].textContent,/record-29/);
  assert.equal(cleared,1,'a new search clears the selection');
  app.unmount();
  const logs=Vue.createApp({render:()=>Vue.h(LogViewer,{entries:[{id:'a',at:'2026-12-01T10:00:00Z',level:'error',source:'Traefik',message:'password=hunter2 failed',details:{token:'abc',route:'web'}},{id:'b',at:'2026-12-01T11:00:00Z',level:'info',source:'cert-manager',message:'ok'}]})});
  logs.mount('#app');await Vue.nextTick();
  assert.match(bodyRows()[0].textContent,/cert-manager/,'newest first');
  assert.doesNotMatch(document.body.textContent,/hunter2/,'secret-looking values are redacted');
  // Vue's runtime keeps the first test's document for Teleport, so check the details through search instead.
  const rowSearch=document.querySelector('tbody tr:last-child').getAttribute('data-search');
  assert.match(rowSearch,/route web/,'details are searchable');assert.doesNotMatch(rowSearch,/abc|hunter2/,'secret details never reach the page');
  logs.unmount();
  // Background tasks: the list pages on the server, 25 at a time, newest first by default.
  const {TaskList,TaskProgress,TaskTray}=api.getComponents(Vue);const queries=[];
  const taskRows=page=>Array.from({length:page===1?25:3},(_,i)=>({id:`t${page}-${i}`,label:`Delete snapshot ${page}-${i}`,status:i===0?'failed':'succeeded',total:2,done:2,failed:i===0?1:0,createdAt:'2026-12-01T10:00:00Z',error:i===0?'1 of 2 failed: Not found.':undefined}));
  const tasks=Vue.createApp({render:()=>Vue.h(TaskList,{load:async query=>{queries.push(query);return {rows:taskRows(query.page),hasNext:query.page===1,total:28};}})});
  tasks.mount('#app');await new Promise(done=>setTimeout(done,0));await Vue.nextTick();
  assert.deepEqual(queries[0],{page:1,pageSize:25,filter:'',sort:''},'server grid contract: one-based page, 25 rows, filter, sort');
  assert.equal(bodyRows().length,25);assert.match(document.body.textContent,/1 of 2 failed: Not found\./,'failure reason shown');
  assert.match(document.querySelector('.rcui-task-legend').textContent,/Queued.*Running.*Succeeded.*Failed.*Cancelled/,'status key above the list');
  [...document.querySelectorAll('.rcui-pager button')].find(b=>b.textContent==='Next').click();await new Promise(done=>setTimeout(done,0));await Vue.nextTick();
  assert.equal(queries.at(-1).page,2);assert.equal(bodyRows().length,3);
  tasks.unmount();
  const progress=Vue.createApp({render:()=>[Vue.h(TaskProgress,{task:{id:'p',label:'Delete 40 snapshots',status:'running',total:40,done:12,failed:2}}),Vue.h(TaskTray,{running:1,failed:3})]});
  progress.mount('#app');await Vue.nextTick();
  assert.match(document.querySelector('.rcui-task-counts').textContent,/12 of 40 done · 2 failed/);
  assert.equal(document.querySelector('.rcui-task-tray-badge').textContent,'3','failed tasks show as a red badge');
  progress.unmount();
  document.body.innerHTML=`<div id="c"><div class="dm-table-wrap">${api.tableMarkup(['Name','Actions'],Array.from({length:40},(_,i)=>`<tr><td>z${i}</td><td>x</td></tr>`).join(''))}</div></div>`;
  const content=document.getElementById('c');api.decorateTables(content);await new Promise(done=>setTimeout(done,0));
  assert.equal([...content.querySelectorAll('tbody tr')].filter(r=>!r.hidden).length,25,'imperative tables page at 25');
  assert.ok(content.querySelector('td.rcui-actions-cell')&&content.querySelector('td.rcui-pin'));
  content.querySelector('[data-page=next]').click();assert.equal([...content.querySelectorAll('tbody tr')].filter(r=>!r.hidden).length,15);
  delete globalThis[KEY];dom.window.close();
});
