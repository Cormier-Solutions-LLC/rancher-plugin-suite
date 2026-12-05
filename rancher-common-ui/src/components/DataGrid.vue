<script lang="ts">
import { defineComponent, h, ref, watch, cloneVNode, Fragment, Comment, isVNode, onMounted, onUpdated, onBeforeUnmount, nextTick } from 'vue';
import HelpTip from './HelpTip.vue';
// Common.UI 0.4.1 record-list rules: at most 25 rows per page, search across the whole
// result set, row actions locked to the right, lockable columns at the left, bulk actions
// in the grid header, and a grid that fills its container and scrolls inside itself.
const MAX_PAGE=25,SEARCH_DELAY=300,LOCKS='rcui-grid-locks:';
const flatten=(nodes:any[]):any[]=>nodes.flatMap(n=>Array.isArray(n)?flatten(n):n?.type===Fragment?flatten(n.children||[]):n?.type===Comment?[]:[n]);
const text=(node:any):string=>typeof node==='string'||typeof node==='number'?String(node):Array.isArray(node)?node.map(text).join(' '):node&&typeof node.children==='string'?node.children:node&&Array.isArray(node.children)?text(node.children):String(node?.props?.label||node?.props?.name||'');
const rebuild=(node:any,props:any,children:any[]):any=>{const result:any=h(node.type,props,children);result.scopeId=node.scopeId;result.slotScopeIds=node.slotScopeIds;return result;};
const value=(cell:any)=>cell?.props?.['data-sort']??text(cell).trim();
const compare=(a:any,b:any)=>{const x=String(a),y=String(b);return /^-?\d+(\.\d+)?$/.test(x)&&/^-?\d+(\.\d+)?$/.test(y)?Number(x)-Number(y):x.localeCompare(y,undefined,{numeric:true,sensitivity:'base'});};
const classes=(cell:any)=>{const c=cell?.props?.class;return (Array.isArray(c)?c.flat(9).join(' '):typeof c==='object'&&c?Object.keys(c).filter(k=>c[k]).join(' '):String(c||''));};
const isSelection=(cell:any)=>/\b(selection-cell|dm-selection)\b/.test(classes(cell));
const isActions=(cell:any,label:string)=>/\bactions-column\b/.test(classes(cell))||/^Actions?$/i.test(label);
const savedLocks=(key:string):string[]=>{try{const v=JSON.parse(globalThis.localStorage?.getItem(LOCKS+key)||'[]');return Array.isArray(v)?v.filter(x=>typeof x==='string'):[];}catch{return [];}};
export default defineComponent({name:'DataGrid',inheritAttrs:false,props:{
  defaultSortColumn:{type:Number,default:-1},defaultSortDescending:{type:Boolean,default:false},
  help:{type:String,default:'Use column headers to sort this list and the lock button to keep a column in view. Search covers every page. Bulk actions appear in this header when rows are selected; an empty list retains its headers.'},
  caption:{type:String,default:''},storageKey:{type:String,default:''},
  pageSize:{type:Number,default:MAX_PAGE},paginate:{type:Boolean,default:true},
  searchable:{type:Boolean,default:true},searchLabel:{type:String,default:'Search'},
  compact:{type:Boolean,default:false},pinFirst:{type:Boolean,default:true},lockable:{type:Boolean,default:true},
  selectedCount:{type:Number,default:0}
},emits:['clear-selection','search'],setup(props,{slots,attrs,emit}){
 const column=ref(props.defaultSortColumn),descending=ref(props.defaultSortDescending);
 const page=ref(1),typed=ref(''),query=ref('');
 const table=ref<HTMLTableElement|null>(null);
 const locked=ref<string[]>([]);let lockKey='';
 let timer:any;watch(typed,next=>{clearTimeout(timer);timer=setTimeout(()=>{query.value=next.trim();},SEARCH_DELAY);});
 // A new search or order starts a new page and a new selection, as in Common.UI.
 watch([query,column,descending],()=>{page.value=1;if(props.selectedCount)emit('clear-selection');});
 watch(query,next=>emit('search',next));
 const selectionState=()=>{const controls=[...table.value?.querySelectorAll<HTMLInputElement>('tbody td.selection-cell input[type=checkbox]')||[]];const selected=controls.filter(input=>input.checked).length;for(const input of table.value?.querySelectorAll<HTMLInputElement>('thead .selection-cell input[type=checkbox]')||[]){input.indeterminate=selected>0&&selected<controls.length;input.setAttribute('aria-checked',input.indeterminate?'mixed':String(controls.length>0&&selected===controls.length));input.disabled=!controls.length;}};
 // Locked columns stack from the left; offsets come from the rendered widths.
 const measure=()=>{const grid=table.value;if(!grid)return;let left=0;[...grid.querySelectorAll<HTMLElement>('thead th[data-pin]')].sort((a,b)=>Number(a.dataset.pin)-Number(b.dataset.pin)).forEach(th=>{grid.style.setProperty(`--rcui-pin-${th.dataset.pin}`,`${left}px`);left+=th.offsetWidth;});};
 let observer:any;
 const after=()=>{void nextTick(()=>{selectionState();measure();});};
 onMounted(()=>{after();if(typeof ResizeObserver!=='undefined'&&table.value){observer=new ResizeObserver(measure);observer.observe(table.value);}});
 onUpdated(after);onBeforeUnmount(()=>{observer?.disconnect();clearTimeout(timer);});
 const choose=(index:number)=>{descending.value=column.value===index?!descending.value:false;column.value=index;};
 const toggleLock=(label:string)=>{locked.value=locked.value.includes(label)?locked.value.filter(k=>k!==label):[...locked.value,label];try{globalThis.localStorage?.setItem(LOCKS+lockKey,JSON.stringify(locked.value));}catch{/* storage unavailable */}};
 return ()=>{
 const nodes=flatten(slots.default?.()||[]);let columns=1;
 const head=nodes.find(n=>n?.type==='thead');
 const headRow=flatten(head?.children||[]).find(row=>row?.type==='tr');
 const headers=flatten(headRow?.children||[]);
 const labels=headers.map(cell=>text(cell).trim());
 const key=props.storageKey||props.caption||labels.join('|');
 if(key!==lockKey){lockKey=key;locked.value=props.lockable?savedLocks(key):[];}
 // Column layout: selection, pinned (first data column, data-pin="start", user locks), the rest, then Actions.
 const selection=headers.map((c,i)=>isSelection(c)?i:-1).filter(i=>i>=0);
 const actions=headers.map((c,i)=>isActions(c,labels[i])?i:-1).filter(i=>i>=0);
 const data=headers.map((_,i)=>i).filter(i=>!selection.includes(i)&&!actions.includes(i));
 const forced=data.filter((i,n)=>(props.pinFirst&&n===0)||headers[i]?.props?.['data-pin']==='start');
 const userPinned=data.filter(i=>!forced.includes(i)&&labels[i]&&locked.value.includes(labels[i]));
 const pinned=[...selection,...forced,...userPinned];
 const order=[...pinned,...data.filter(i=>!pinned.includes(i)),...actions];
 const pinOf=(i:number)=>pinned.indexOf(i);
 const dataRows=nodes.filter(n=>n?.type==='tbody').flatMap(n=>flatten(n.children||[])).filter(row=>row?.type==='tr').map(row=>flatten(row.children||[])).filter(cells=>!cells.some(cell=>cell?.props?.colspan));
 const alignments=headers.map((header,index)=>{
   const explicit=header?.props?.['data-align'];if(explicit)return explicit;
   const label=labels[index];if(/^(Actions?|Port|Count|Size|Progress|Resources|Services|Drafts|Services \/ drafts)$/i.test(label))return 'right';
   const values=dataRows.map(cells=>text(cells[index]).trim()).filter(Boolean);
   return values.length&&values.every(value=>/^-?[\d,]+(?:\.\d+)?%?$/.test(value))?'right':'left';
 });
 const decorate=(cell:any,index:number,heading=false)=>{const pin=pinOf(index);const props:any={...cell.props,class:[cell.props?.class,alignments[index]==='right'?'grid-number':'grid-text',pin>=0&&'rcui-pin',actions.includes(index)&&'rcui-actions-cell']};
   if(pin>=0){props['data-pin']=String(pin);props.style=[cell.props?.style,{left:`var(--rcui-pin-${pin}, 0px)`}];if(pin===pinned.length-1)props['data-pin-last']='';}
   if(heading&&pin<0)delete props['data-pin'];return props;};
 const arrange=(cells:any[])=>cells.length===headers.length?order.map(i=>cells[i]):cells;
 // Bundle each record with its attached detail rows; group headings keep their place.
 const units:any[]=[];let bundles:any[]=[];
 const searchText=(row:any)=>String(row.props?.['data-search']??text(row)).toLowerCase();
 const flush=()=>{if(column.value>=0)bundles.sort((a,b)=>compare(value(flatten(a.rows[0].children||[])[column.value]),value(flatten(b.rows[0].children||[])[column.value]))*(descending.value?-1:1));units.push(...bundles);bundles=[];};
 for(const body of nodes.filter(n=>n?.type==='tbody'))for(const row of flatten(body.children||[]).filter(r=>r?.type==='tr')){const cells=flatten(row.children||[]);if(cells[0]?.type==='th'&&cells[0]?.props?.colspan){flush();units.push({group:row});}else if(cells.length===1&&cells[0]?.props?.colspan){if(bundles.length)bundles[bundles.length-1].rows.push(row);else units.push({group:row});}else bundles.push({rows:[row],text:searchText(row)});}
 flush();
 const needle=query.value.toLowerCase();
 const matching=units.filter(unit=>unit.group||!needle||unit.text.includes(needle));
 const records=matching.filter(unit=>!unit.group);
 const size=Math.max(1,Math.min(MAX_PAGE,Math.floor(props.pageSize)||MAX_PAGE));
 const paging=props.paginate;
 const pages=paging?Math.max(1,Math.ceil(records.length/size)):1;
 const current=Math.min(page.value,pages);
 const first=paging?(current-1)*size:0,last=paging?first+size:records.length;
 const shown=new Set(records.slice(first,last));
 const visible:any[]=[];let heading:any=null;
 for(const unit of matching){if(unit.group){heading=unit.group;continue;}if(!shown.has(unit))continue;if(heading){visible.push(heading);heading=null;}visible.push(...unit.rows);}
 const rendered=nodes.map(node=>{if(!isVNode(node))return node;
  if(node.type==='thead'){const rows=flatten(node.children as any[]||[]).map(row=>{if(row.type!=='tr')return row;const cells=flatten(row.children||[]);columns=cells.length;const last=order[order.length-1];return rebuild(row,row.props,arrange(cells.map((cell,index)=>{
   const label=text(cell).trim();const original=Array.isArray(cell.children)?cell.children:[cell.children];const help=index===last?[h(HelpTip,{text:props.help,label:'Grid Help'})]:[];
   const lockable=props.lockable&&data.includes(index)&&!forced.includes(index)&&!!label;const lockButton=lockable?[h('button',{type:'button',class:'rcui-lock','data-locked':String(userPinned.includes(index)),'aria-pressed':String(userPinned.includes(index)),'aria-label':`${userPinned.includes(index)?'Unlock':'Lock'} ${label} Column`,title:`${userPinned.includes(index)?'Unlock':'Lock'} ${label} Column`,onClick:()=>toggleLock(label)})]:[];
   if(cell.type!=='th'||!label||/^(Actions?|Select)/i.test(label))return help.length?rebuild(cell,decorate(cell,index,true),[...original,...help]):cloneVNode(cell,decorate(cell,index,true)) as any;
   return rebuild(cell,{...decorate(cell,index,true),'aria-sort':column.value===index?(descending.value?'descending':'ascending'):'none'},[h('button',{type:'button',class:'sort-header',onClick:()=>choose(index),'aria-label':`Sort By ${label}`},[...original,h('span',{'aria-hidden':'true',class:'sort-direction'},column.value===index?(descending.value?' ▾':' ▴'):' ↕')]),...lockButton,...help]);
  })));});return rebuild(node,node.props,rows);}
  if(node.type!=='tbody')return node;
  if(node!==nodes.find(n=>n?.type==='tbody'))return null;
  if(!visible.length)return rebuild(node,node.props,[h('tr',[h('td',{colspan:columns,class:'grid-empty'},needle?'No Rows Match This Search':'No Results Available')])]);
  return rebuild(node,node.props,visible.map(row=>{const cells=flatten(row.children||[]);if(cells.some(cell=>cell?.props?.colspan))return row;return rebuild(row,row.props,arrange(cells.map((cell,index)=>cloneVNode(cell,decorate(cell,index)) as any)));}));
 });
 const grid=h('table',{...attrs,ref:table,class:[attrs.class,'data-grid','rcui-grid',pinned.length&&'rcui-grid-pinned']},rendered);
 const bulk=props.selectedCount>0;
 const showHeader=!props.compact||records.length>size||!!typed.value||bulk||!!slots.toolbar;
 const showFooter=paging&&(!props.compact||pages>1);
 const caption=props.caption||'Rows';
 const header=showHeader?h('div',{class:'rcui-grid-header'},[
   props.searchable?h('div',{class:'rcui-grid-search',role:'search'},[h('input',{type:'search',class:'rcui-grid-search-input',maxlength:200,value:typed.value,placeholder:props.searchLabel,'aria-label':`${props.searchLabel} ${caption}`,onInput:(e:any)=>{typed.value=e.target.value;},onKeydown:(e:any)=>{if(e.key==='Enter'){clearTimeout(timer);query.value=typed.value.trim();}}})]):null,
   bulk?h('div',{class:'rcui-grid-bulk',role:'toolbar','aria-label':'Selected Rows'},[h('span',{class:'rcui-grid-count',role:'status'},`${props.selectedCount} Selected`),slots.bulk?.(),h('button',{type:'button',class:'rcui-grid-clear',onClick:()=>emit('clear-selection')},'Clear')])
     :slots.toolbar?h('div',{class:'rcui-grid-toolbar'},slots.toolbar()):null
 ]):null;
 const footer=showFooter?h('div',{class:'rcui-grid-footer'},[
   h('span',{class:'rcui-grid-range',role:'status'},records.length?`Rows ${first+1}–${Math.min(last,records.length)} of ${records.length}`:'0 Rows'),
   h('nav',{class:'rcui-pager','aria-label':`${caption} Pages`},[
     h('button',{type:'button',disabled:current<=1,'aria-label':'Previous Page',onClick:()=>{page.value=Math.max(1,current-1);}},'‹'),
     h('span',{class:'rcui-pager-page','aria-current':'page'},`Page ${current} of ${pages}`),
     h('button',{type:'button',disabled:current>=pages,'aria-label':'Next Page',onClick:()=>{page.value=Math.min(pages,current+1);}},'›')
   ])
 ]):null;
 return h('section',{class:['rcui-grid-frame',{'rcui-grid-compact':props.compact}],'aria-label':props.caption||undefined},[header,h('div',{class:'rcui-grid-body'},[grid]),footer]);};
}});
</script>
<style>.snm .sort-header{display:inline-flex;align-items:center;gap:3px;padding:0!important;background:transparent!important;border:0!important;color:inherit!important;font:inherit!important;text-align:left;cursor:pointer}.snm .sort-header:focus-visible{outline:2px solid #73b5ff;outline-offset:3px}.sort-direction{opacity:.6;font-size:10px}.snm .grid-empty{text-align:center!important;padding:28px!important;color:#a5b1c3}</style>

<style>.snm .data-grid .grid-text{text-align:left!important}.snm .data-grid .grid-number{text-align:right!important;font-variant-numeric:tabular-nums}.snm .data-grid .sort-header{text-align:inherit!important}</style>
