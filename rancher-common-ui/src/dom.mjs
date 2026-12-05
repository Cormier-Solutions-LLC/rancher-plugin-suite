export const escapeHTML = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function tableMarkup(headers, rows, { emptyMessage='No Results Available' }={}) {
  // Headers and rows are manager-produced, escaped markup; empty labels are always escaped here.
  return `<div class="dm-table-wrap dm-inventory"><table class="rcui-grid"><thead><tr>${headers.map(header=>`<th>${header}</th>`).join('')}</tr></thead><tbody>${rows||`<tr><td colspan="${headers.length}" class="dm-empty grid-empty">${escapeHTML(emptyMessage)}</td></tr>`}</tbody></table></div>`;
}
// Imperative consumers use the same runtime as Vue consumers. Business actions stay in the manager.
export function decorateTables(content, { sort = {key:'',direction:1}, suspended = false, onSort, pageSize = GRID_PAGE_SIZE } = {}) {
  if (suspended) return;
  [...content.querySelectorAll('table')].forEach((grid,index) => {
    if (grid.classList.contains('data-grid')) return; // Vue DataGrid owns its own sort state.
    grid.classList.add('rcui-grid');
    [...grid.querySelectorAll('thead th')].forEach((heading,column) => {
      if(heading.querySelector('input')||/^(Actions?|Select)$/i.test(heading.textContent.trim())||!heading.textContent.trim())return;
      const label=heading.dataset.sortLabel||heading.textContent.trim(),key=index+':'+column;
      heading.dataset.sortLabel=label;
      heading.innerHTML=`<button type="button" class="dm-sort sort-header" data-action="sort" data-grid="${index}" data-column="${column}">${escapeHTML(label)} <span class="sort-direction" aria-hidden="true">${sort.key===key?(sort.direction===1?'▴':'▾'):'↕'}</span></button>`;
      heading.setAttribute('aria-sort',sort.key===key?(sort.direction===1?'ascending':'descending'):'none');
      if(onSort)heading.querySelector('button').onclick=()=>onSort(index,column);
    });
    // Paging runs after the manager's own synchronous sort of this render.
    queueMicrotask(()=>{if(grid.isConnected)enhanceGrid(content,grid,index,pageSize);});
  });
}
// Common.UI record-list rules for imperative tables: 25 rows per page with a pager,
// first column and selection locked at the left, Actions locked at the right, and an
// inner scroll area. The manager's own toolbar search filters the whole result set.
export const GRID_PAGE_SIZE = 25;
const pages = new WeakMap();
function enhanceGrid(content, grid, index, pageSize = GRID_PAGE_SIZE) {
  const size = Math.max(1, Math.min(GRID_PAGE_SIZE, pageSize));
  const headers = [...grid.querySelectorAll('thead th')];
  const labels = headers.map(th => (th.dataset.sortLabel || th.textContent).trim());
  const selection = headers.map((th, i) => th.querySelector('input[type=checkbox]') || th.classList.contains('dm-selection') ? i : -1).filter(i => i >= 0);
  const actions = labels.map((label, i) => /^Actions?$/i.test(label) || headers[i].classList.contains('actions-column') ? i : -1).filter(i => i >= 0);
  const firstData = labels.findIndex((label, i) => !selection.includes(i) && !actions.includes(i) && label);
  const pinned = [...selection, ...(firstData >= 0 ? [firstData] : [])];
  const body = grid.tBodies[0];
  const rows = body ? [...body.rows] : [];
  const cellsAt = column => [headers[column], ...rows.filter(row => row.cells.length === headers.length).map(row => row.cells[column])].filter(Boolean);
  pinned.forEach((column, order) => cellsAt(column).forEach(cell => { cell.classList.add('rcui-pin'); cell.dataset.pin = String(order); cell.style.left = `var(--rcui-pin-${order}, 0px)`; if (order === pinned.length - 1) cell.dataset.pinLast = ''; }));
  actions.forEach(column => cellsAt(column).forEach(cell => cell.classList.add('rcui-actions-cell')));
  const measure = () => { let left = 0; pinned.forEach((column, order) => { grid.style.setProperty(`--rcui-pin-${order}`, `${left}px`); left += headers[column]?.offsetWidth || 0; }); };
  measure(); globalThis.requestAnimationFrame?.(measure);
  // Bundle detail rows (a single spanning cell) with the record above them.
  const bundles = [];
  for (const row of rows) { if (row.cells.length === 1 && row.cells[0].colSpan > 1 && bundles.length) bundles.at(-1).push(row); else bundles.push([row]); }
  const records = bundles.filter(bundle => !(bundle.length === 1 && bundle[0].cells.length === 1 && bundle[0].cells[0].colSpan > 1 && bundle[0].querySelector('.grid-empty,.dm-empty')));
  const wrap = grid.closest('.dm-table-wrap') || grid.parentElement;
  wrap?.classList.add('rcui-grid-body');
  let footer = wrap?.nextElementSibling?.classList.contains('rcui-grid-footer') ? wrap.nextElementSibling : null;
  if (records.length <= size) { footer?.remove(); return; }
  if (!pages.has(content)) pages.set(content, new Map());
  const key = `${index}:${labels.join('|')}`;
  const state = pages.get(content).get(key) || { page: 1, total: records.length };
  if (state.total !== records.length) Object.assign(state, { page: 1, total: records.length });
  pages.get(content).set(key, state);
  const count = Math.ceil(records.length / size);
  const show = () => {
    state.page = Math.min(Math.max(1, state.page), count);
    const first = (state.page - 1) * size;
    records.forEach((bundle, i) => bundle.forEach(row => { row.hidden = i < first || i >= first + size; }));
    footer.querySelector('.rcui-grid-range').textContent = `Rows ${first + 1}–${Math.min(first + size, records.length)} of ${records.length}`;
    footer.querySelector('.rcui-pager-page').textContent = `Page ${state.page} of ${count}`;
    footer.querySelector('[data-page=previous]').disabled = state.page <= 1;
    footer.querySelector('[data-page=next]').disabled = state.page >= count;
  };
  if (!footer) {
    footer = document.createElement('div'); footer.className = 'rcui-grid-footer';
    footer.innerHTML = `<span class="rcui-grid-range" role="status"></span><nav class="rcui-pager" aria-label="Table pages"><button type="button" data-page="previous" aria-label="Previous Page">‹</button><span class="rcui-pager-page" aria-current="page"></span><button type="button" data-page="next" aria-label="Next Page">›</button></nav>`;
    wrap.after(footer);
  }
  footer.querySelector('[data-page=previous]').onclick = event => { event.stopPropagation(); state.page--; show(); };
  footer.querySelector('[data-page=next]').onclick = event => { event.stopPropagation(); state.page++; show(); };
  show();
}
export function mountDialog(container, { title, body, onClose }) {
  const previous=document.activeElement;
  container.innerHTML=`<div class="dm-overlay rcui-overlay"><section class="dm-dialog rcui-dialog" role="dialog" aria-modal="true" aria-labelledby="rcui-dialog-title"><h2 id="rcui-dialog-title">${escapeHTML(title)}</h2>${body}</section></div>`;
  const dialog=container.querySelector('[role=dialog]');
  const controls=()=>[...dialog.querySelectorAll('button:not(:disabled),a[href],input:not(:disabled),select:not(:disabled),textarea:not(:disabled),[tabindex="0"]')].filter(e=>!e.hidden);
  const key=event=>{if(event.key==='Escape'){event.preventDefault();onClose?.();}if(event.key==='Tab'){const list=controls(),first=list[0],last=list.at(-1);if(!list.length){event.preventDefault();return}if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus()}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus()}}};
  dialog.addEventListener('keydown',key);controls()[0]?.focus();
  return ()=>{dialog.removeEventListener('keydown',key);if(previous?.isConnected)previous.focus();};
}
export function reviewMarkup(changes) {
  return `<div class="rcui-change-review">${(Array.isArray(changes)?changes:[changes]).map(change=>`<section class="rcui-review-item"><h3>${escapeHTML(change?.name || change?.zone || change?.kind || 'Proposed Change')}</h3><dl>${Object.entries(change||{}).filter(([key])=>key!=='id').map(([key,value])=>`<dt>${escapeHTML(key)}</dt><dd>${escapeHTML(typeof value==='object'?JSON.stringify(value,null,2):value)}</dd>`).join('')}</dl></section>`).join('')}</div>`;
}
export function layoutMarkup(kind, body, { variant = 'stacked' } = {}) {
  if(!['overview','detail','flow'].includes(kind))throw new Error('Unknown layout');
  if(!['stacked','master-detail','boxed','inline'].includes(variant))throw new Error('Unknown layout variant');
  return `<div class="rcui-${kind} rcui-${variant}">${body}</div>`;
}
