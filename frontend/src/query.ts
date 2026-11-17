import {flushSync} from 'react-dom';
import {api, type ApiError} from './api';
import {refreshDetail, route, screenHooks, selectConnection, useTableConnection} from './connections';
import {ResultGrid, type Completion, type Conversation, type Highlight, type Sheets} from './legacy';
import {SqlCompletion, type Statement} from './sqlCompletion';
import {activeResult, blocked, formatDate, get, hasScopes, notice, runBusy, set, touchResults, type Preview, type PreviewCell, type ResultTab, type Table} from './store';

// Requests from the editor and the explorer, and the result tabs they open (the previous page's app.js).

// Hosted editor parts, attached once the query tab is on the page.
export const editor = {} as {sheets: Sheets; completion: Completion; highlight: Highlight; conversation: Conversation};
const input = () => document.getElementById('request-input') as HTMLTextAreaElement;
const engine = () => get().detail?.connection.engine || 'mariadb';
const message = (error: unknown) => (error as Error).message;

export const switchToQuery = () => set({tab: 'query'});

// A connection became the query target: its editor tabs, its latest result tab, no old progress.
screenHooks.opened.push(detail => {
  clearProgress();
  editor.sheets.load(detail.connection.id, detail.worksheets);
  const c = detail.connection;
  for (const tab of get().resultTabs) {
    if (tab.connectionId === c.id && tab.connectionRevision !== c.revision && tab.response?.result?.edit) {
      delete tab.response.result.edit;
      tab.editStale = true;
    }
  }
  set(state => ({selectedTable: null, inputChoice: false, activeResultId: [...state.resultTabs].reverse().find(t => t.connectionId === c.id)?.id || null}));
});
screenHooks.revised = () => invalidateGridEdits();
screenHooks.mayClose = () => get().resultTabs.every(tab => tab.connectionId !== get().active || discardGridPrompt(tab));
screenHooks.closed = () => {
  editor.sheets.detach();
  set({selectedTable: null});
};

// ---- Result tabs

export function newResultTab(text: string, table: Table | null = null) {
  const state = get(), number = state.resultCounter + 1, c = state.detail!.connection;
  const tab: ResultTab = {id: 'result-' + number, title: table ? table.schema + '.' + table.name : '조회 ' + number, number, input: text, table, status: 'loading',
    connectionId: c.id, connectionRevision: c.revision, connectionName: c.name};
  set({resultCounter: number, resultTabs: [...state.resultTabs, tab], activeResultId: tab.id});
  return tab;
}

export function removeResultTab(id: string) {
  set(state => {
    const index = state.resultTabs.findIndex(t => t.id === id);
    if (index < 0) return {};
    const resultTabs = state.resultTabs.filter(t => t.id !== id);
    if (state.activeResultId !== id) return {resultTabs};
    const fallback = resultTabs[Math.min(index, resultTabs.length - 1)];
    return {resultTabs, activeResultId: fallback && fallback.connectionId === state.active ? fallback.id : null};
  });
}

// A tab of another connection switches to that connection first.
export async function activateResultTab(id: string) {
  const tab = get().resultTabs.find(t => t.id === id);
  if (!tab) return false;
  if (tab.connectionId !== get().active) {
    await selectConnection(tab.connectionId);
    if (get().active !== tab.connectionId) return false;
  }
  flushSync(() => set({activeResultId: id}));
  document.getElementById(id)?.focus();
  return true;
}

// The current result's SELECT, which a follow-up question may refer to (never its rows).
export function currentView() {
  const tab = activeResult(), c = get().detail?.connection;
  if (!tab?.response?.result || !tab.sql || tab.response.export || tab.response.explain || !c) return null;
  if (tab.connectionId !== c.id || tab.connectionRevision !== c.revision) return null;
  return {connectionId: tab.connectionId, revision: tab.connectionRevision, sql: tab.response.result.viewSql || tab.sql};
}

export function validExportTab(tab: ResultTab | undefined) {
  const c = get().detail?.connection;
  return Boolean(tab?.response?.export && c && tab.connectionId === c.id && tab.connectionRevision === c.revision);
}

const resetOutput = () => set({inputChoice: false});

// Unsaved cell edits in a tab are dropped only after asking.
export const discardGridPrompt = (tab: ResultTab | undefined) => !tab?.grid?.dirty() || window.confirm('이 탭의 미저장 변경을 버릴까요?');

// The next or previous 500 rows of the active result, keeping its sort and filter.
export function pageResult(direction: 1 | -1) {
  const state = get(), tab = activeResult(state), result = tab?.response?.result, sql = tab?.response?.pageSql || tab?.sql;
  if (!tab || !result || !sql || blocked(state)) return;
  if (tab.connectionId !== state.active || tab.connectionRevision !== state.detail?.connection.revision) {
    notice('연결이 바뀌어 이어서 조회할 수 없습니다. 다시 실행하세요.', true);
    return;
  }
  if (!discardGridPrompt(tab)) return;
  const offset = Math.max(0, (result.offset || 0) + direction * 500);
  return runBusy(direction > 0 ? 'page-next' : 'page-prev', '다음 행을 조회하는 중…', async () => {
    const page = await api<Response>(route('/query'), {sql, offset, ...(tab.sort ? {sort: tab.sort} : {}), ...(tab.filter ? {filter: tab.filter} : {})});
    if (!tab.response) return;
    tab.response.result = page;
    delete tab.grid;
    touchResults();
    if (activeResult() === tab) document.getElementById('results')!.scrollTop = 0;
    notice(tab.sort || /\border\s+by\b/i.test(sql) ? '' : '정렬 조건(ORDER BY)이 없어 페이지 사이 행 순서가 보장되지 않습니다.');
  });
}

// Server responses are read field by field as on the previous page; typed when their screens settle.
type Response = any;

export function displayResponse(response: Response, tab: ResultTab) {
  if (response.needsInputType) {
    removeResultTab(tab.id);
    set({inputChoice: true});
    notice(response.message);
    return;
  }
  // Result edit snapshots stay in memory; write approval tokens never belong to tabs.
  tab.response = {inputType: response.inputType, sql: response.sql, pageSql: response.pageSql, formattedSql: response.formattedSql, message: response.message,
    result: response.result, export: response.export, hasPreview: Boolean(response.preview)};
  tab.status = 'success';
  tab.sort = null;
  tab.filter = null;
  tab.filterDraft = null;
  tab.totalRows = null;
  if (response.sql) tab.sql = response.sql;
  if (!tab.table) tab.title = response.export ? (response.export.migration ? '마이그레이션 SQL ' : 'INSERT 추출 ') + tab.number
    : response.inputType === 'natural' ? '자연어 조회 ' + tab.number : 'SQL 조회 ' + tab.number;
  touchResults();
  if (response.preview) showPreview(response.preview);
  notice(response.historyWarning || response.result?.auditWarning || (response.preview ? '변경 미리보기입니다. 아직 적용하지 않았습니다.' : '요청을 처리했습니다.'));
}

// Several statements: one result tab per SELECT, in script order.
function showScriptResults(response: Response, label: string, prefix = 'SQL') {
  const items = response.results || [];
  items.forEach((item: Response, i: number) => {
    const tab = newResultTab(label);
    tab.requestId = response.requestId;
    displayResponse({inputType: 'sql', requestId: response.requestId, sql: item.sql, pageSql: item.sql, result: item.result}, tab);
    tab.scriptLabel = prefix + ' ' + (i + 1) + '/' + items.length;
    tab.title = tab.scriptLabel + ' · ' + tab.number;
  });
  touchResults();
}

// ---- Write previews

// Edits of the target's results stop being editable once the connection or its data changed.
export function invalidateGridEdits() {
  for (const tab of get().resultTabs) {
    if (tab.connectionId === get().active && tab.response?.result?.edit) {
      delete tab.response.result.edit;
      tab.editStale = true;
    }
  }
  touchResults();
}

export function showPreview(data: Preview['data'], cell: PreviewCell | null = null, script: Preview['script'] = null, extra = '') {
  set({preview: {data, cell, script, notice: (data.notice || '표시된 변경 대상을 확인하세요. 적용 시 대상을 다시 검증합니다.') + extra, error: '', armed: true}});
}

const previewError = (error: string) => set(state => ({preview: state.preview && {...state.preview, error}}));

// Cell, row addition and row deletion drafts of the active tab go to the server for a preview. The keyboard save
// gesture (⌘/Ctrl+S, ⌘/Ctrl+Enter in the grid) approves plain cell updates at once; row changes still need review.
export function previewGrid(tab: ResultTab, save = false) {
  const state = get();
  if (tab.id !== state.activeResultId || blocked(state)) return;
  if (tab.connectionId !== state.active || tab.connectionRevision !== state.detail?.connection.revision) return;
  const edit = tab.response?.result?.edit;
  if (!edit || !tab.grid?.dirty()) return;
  const changes = tab.grid.changes(), {deletes, inserts} = tab.grid.rowOps();
  const cell: PreviewCell = {grid: true, connectionId: tab.connectionId, revision: tab.connectionRevision, resultId: tab.id, sql: tab.sql};
  const connectionName = state.detail.connection.name;
  // The grid's own button is not a React element: mark it while the preview runs, as the previous page did.
  const button = document.getElementById('grid-preview') as HTMLButtonElement | null, label = button?.textContent;
  if (button) { button.disabled = true; button.textContent = '처리 중…'; }
  return runBusy('grid-preview', save ? '셀 변경을 저장하는 중…' : '변경 내용을 확인하는 중…', async () => {
    try {
      const preview = await api<Response>(route('/grid-preview'), {editToken: edit.token, changes, deletes, inserts});
      if (save && !deletes.length && !inserts.length) {
        if (get().active !== cell.connectionId || get().detail?.connection.revision !== cell.revision) throw new Error('연결이 변경됐습니다. 다시 조회하세요.');
        await applyPreview(preview, cell, null, connectionName);
        return;
      }
      showPreview(preview, cell);
      notice('아직 DB에 반영하지 않았습니다. 변경 내용을 확인하고 적용하세요.');
    } finally {
      if (button) { button.disabled = false; button.textContent = label ?? ''; }
    }
  });
}

// Applies a reviewed preview with its one-use token; the server re-validates the targets.
async function applyPreview(preview: Response, cell: PreviewCell | null, script: Preview['script'], confirmName: string) {
  set(state => ({preview: state.preview && {...state.preview, armed: false}}));
  let result: Response;
  try {
    result = await api(route('/confirm'), {token: preview.token, ...(preview.requiresConfirmName ? {confirmName} : {})});
  } catch (error) {
    const open = get().preview !== null, retry = open && /연결 이름/.test(message(error));
    previewError(message(error));
    // A mistyped name keeps the preview and the grid draft usable; other failures invalidate the edit snapshot.
    if (retry) set(state => ({preview: state.preview && {...state.preview, armed: true}}));
    if (cell && !retry) invalidateGridEdits();
    throw error;
  }
  if (cell?.grid) get().resultTabs.find(t => t.id === cell.resultId)?.grid?.discard();
  set({preview: null});
  invalidateGridEdits();
  let warning = result.auditWarning || '';
  const add = (text: string) => { warning += (warning ? ' ' : '') + text; };
  if (cell && get().active === cell.connectionId && get().detail!.connection.revision === cell.revision) {
    const tab = get().resultTabs.find(t => t.id === cell.resultId);
    if (tab) {
      try {
        tab.response.result = await api(route('/query'), {sql: cell.sql});
        tab.editStale = false;
        touchResults();
        if (cell.grid && tab.response.result.rowCount === 0) warning += ' PK 또는 조건 변경으로 행이 현재 조회 범위에서 빠졌을 수 있습니다.';
      } catch (error) {
        add('변경은 저장됐지만 조회 결과를 갱신하지 못했습니다. 다시 조회하세요: ' + message(error));
      }
    }
  }
  // A structure change refreshes the collected schema so the explorer and completion see it.
  if (result.ddl || result.restored) {
    try {
      const schema = await api<Response>(route('/schema'), {});
      set(state => ({detail: state.detail && {...state.detail, schema}}));
    } catch (error) {
      add('구조 변경은 실행했지만 스키마를 다시 수집하지 못했습니다: ' + message(error));
    }
  }
  try { await refreshDetail(); } catch (error) { add('변경은 적용되었지만 화면 정보를 갱신하지 못했습니다: ' + message(error)); }
  // Reads in an applied script run afterwards so their results show the new state.
  if (script?.reads.length) {
    const results = [];
    for (const sql of script.reads) {
      try { results.push({sql, result: await api(route('/query'), {sql})}); } catch (error) { add('적용 후 조회 실패: ' + message(error)); }
    }
    showScriptResults({results}, script.label, '적용 후 조회');
  }
  if (result.restored) { notice('덤프를 복원했습니다.' + (warning ? ' · ' + warning : ''), Boolean(warning)); return; }
  if (result.ddl) { notice('구조 변경(' + result.action + ')을 실행했습니다.' + (warning ? ' · ' + warning : ''), Boolean(warning)); return; }
  notice('변경을 적용했습니다. ' + (result.statements ? result.statements + '개 문장 · ' : '') + '영향받은 행: ' + result.affectedRows + (warning ? ' · ' + warning : ''), Boolean(warning));
}

export function confirmWrite(confirmName: string) {
  const preview = get().preview;
  if (!preview?.armed) return;
  return runBusy('confirm-write', '검토한 변경을 적용하는 중…', () => applyPreview(preview.data, preview.cell, preview.script, confirmName));
}

export const previewExpiry = (data: Preview['data']) => '승인 유효 기한: ' + formatDate(data.expiresAt);

// Leaving the page with unsaved cell edits asks first.
window.addEventListener('beforeunload', event => {
  if (get().resultTabs.some(tab => tab.grid?.dirty())) { event.preventDefault(); event.returnValue = ''; }
});

// ---- Result tools

// Sort, filter, counting and full downloads re-run the tab's own SQL.
export const sortable = (tab: ResultTab | undefined) => Boolean(tab?.response && !tab.response.export && (tab.response.pageSql || tab.sql));
const tabQuery = (tab: ResultTab) => ({sql: tab.response.pageSql || tab.sql, ...(tab.filter ? {filter: tab.filter} : {})});
type Sort = {column: number; desc: boolean} | null;

function sameTarget(tab: ResultTab, action: string) {
  const state = get();
  if (tab.connectionId === state.active && tab.connectionRevision === state.detail?.connection.revision) return true;
  notice('연결이 바뀌어 ' + action + ' 수 없습니다. 다시 실행하세요.', true);
  return false;
}

// Sort and filter re-run the tab's SQL from the first page; the server validates both again.
export function requery(tab: ResultTab, {sort, filter}: {sort: Sort; filter: string | null}, text: string) {
  if (blocked(get()) || !sortable(tab) || !sameTarget(tab, '다시 조회할') || !discardGridPrompt(tab)) return;
  return runBusy('requery', text, async () => {
    const page = await api<Response>(route('/query'), {sql: tab.response.pageSql || tab.sql, offset: 0, ...(sort ? {sort} : {}), ...(filter ? {filter} : {})});
    if (!tab.response) return;
    if ((filter || null) !== tab.filter) tab.totalRows = null;
    tab.sort = sort;
    tab.filter = filter || null;
    tab.filterDraft = null;
    tab.response.result = page;
    delete tab.grid;
    touchResults();
    if (activeResult() === tab) document.getElementById('results')!.scrollTop = 0;
    notice(filter ? '필터를 적용했습니다: ' + page.rowCount + (page.truncated ? '행 이상' : '행') : '');
  });
}

// Header sort re-runs the tab's SQL with ORDER BY <result column position>; the third click restores the SQL's own order.
export function sortResult(tab: ResultTab, column: number) {
  const current = tab.sort as Sort;
  const next = current?.column !== column ? {column, desc: false} : current.desc ? null : {column, desc: true};
  return requery(tab, {sort: next, filter: tab.filter || null}, '정렬하여 다시 조회하는 중…');
}

const columnName = (column: string | {name: string}) => typeof column === 'string' ? column : column.name;

// "이 값으로 필터" / "이 값 제외" from a cell, added to the tab's filter.
export function filterByValue(tab: ResultTab, column: number, value: unknown, exclude: boolean) {
  const engine = get().detail!.connection.engine, name = SqlCompletion.quoteIdent(engine, columnName(tab.response.result.columns[column]));
  const condition = value === null ? name + (exclude ? ' IS NOT NULL' : ' IS NULL') : name + (exclude ? ' <> ' : ' = ') + SqlCompletion.sqlString(engine, value);
  const old = tab.filter;
  return requery(tab, {sort: tab.sort as Sort, filter: old ? (/\bor\b/i.test(old) ? '(' + old + ')' : old) + ' AND ' + condition : condition}, '필터를 적용하여 다시 조회하는 중…');
}

// A new SQL tab, run like a typed statement.
function openSqlTab(sql: string) {
  const state = get();
  if (blocked(state)) return;
  return performRequest('run-request', 'execute', {input: sql, provider: state.provider, inputType: 'sql', connectionRevision: state.detail!.connection.revision, contextRequestId: null, viewContext: null});
}

// FK navigation from a plain single-table result row (server-detected `source`): opens the referenced rows, or the
// rows referencing this one, as a normal validated SQL request in a new tab. Values are the row as read from the DB.
export function referenceItems(tab: ResultTab, row: unknown[]): [string, () => void][] {
  const state = get(), data = tab.response.result, tables = state.detail?.schema?.tables || [];
  const table = tables.find(t => t.schema === data.source.schema && t.name === data.source.table);
  if (!table || tab.connectionId !== state.active) return [];
  const engine = state.detail!.connection.engine, q = (name: string) => SqlCompletion.quoteIdent(engine, name);
  const names: string[] = data.columns.map(columnName), info = SqlCompletion.tableInfo(table, tables);
  const where = (pairs: [string, string][]) => {
    const parts = [];
    for (const [column, value] of pairs) {
      const i = names.indexOf(value);
      if (i < 0 || row[i] === null || row[i] === undefined) return null;
      parts.push(q(column) + ' = ' + SqlCompletion.sqlString(engine, row[i]));
    }
    return parts.join(' AND ');
  };
  const open = (schema: string, name: string, condition: string) => () => openSqlTab('SELECT *\nFROM ' + q(schema) + '.' + q(name) + '\nWHERE ' + condition);
  const items: [string, () => void][] = [];
  for (const fk of info.foreignKeys) {
    const condition = where(fk.pairs.map(([local, remote]) => [remote, local]));
    if (condition) items.push(['참조 행 열기 → ' + fk.target + ' (' + fk.pairs.map(p => p[0]).join(', ') + ')', open(fk.schema, fk.table, condition)]);
  }
  for (const ref of info.referencedBy) {
    const condition = where(ref.pairs);
    if (condition) items.push(['이 행을 참조하는 행 → ' + ref.source + ' (' + ref.pairs.map(p => p[0]).join(', ') + ')', open(ref.schema, ref.table, condition)]);
  }
  return items.slice(0, 8);
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');

// The loaded rows of the active tab as a file. Exact edit snapshots keep big integers/decimals as text.
export function downloadResult(format: string) {
  const tab = activeResult(), result = tab?.response?.result;
  if (!tab || !result?.columns?.length) return;
  const columns: string[] = result.columns.map(columnName);
  const rows = result.edit?.values || (result.rows || []).map((row: unknown[] | Record<string, unknown>) => Array.isArray(row) ? row : columns.map(c => row[c]));
  let blob: Blob;
  try { blob = ResultGrid.exportBlob(format, columns, rows); } catch (error) { notice(message(error), true); return; }
  saveBlob(blob, (tab.table ? tab.table.name : 'db-workbench-result') + '-' + stamp() + '.' + format);
  notice((result.offset || result.truncated ? '현재 페이지 ' : '') + rows.length + '행을 ' + format.toUpperCase() + ' 파일로 저장했습니다.' + (tab.grid?.dirty() ? ' 저장하지 않은 셀 변경은 포함하지 않았습니다.' : ''));
}

function usableTab(tab: ResultTab | undefined): tab is ResultTab {
  return Boolean(tab && sortable(tab) && !blocked(get()) && sameTarget(tab, '다시 조회할'));
}

export function countRows() {
  const tab = activeResult();
  if (!usableTab(tab)) return;
  return runBusy('count-rows', '전체 결과의 행 수를 세는 중…', async () => {
    const r = await api<{rowCount: string | number}>(route('/count'), tabQuery(tab));
    tab.totalRows = r.rowCount;
    touchResults();
    notice('전체 ' + BigInt(r.rowCount).toLocaleString() + '행' + (tab.filter ? ' (필터 적용)' : '') + ' · 지금 기준');
  });
}

// Every row, streamed by the server; an interrupted stream rejects here instead of saving a partial file.
export function downloadAll(format: string) {
  const tab = activeResult();
  if (!usableTab(tab)) return;
  return runBusy('download-all', '전체 결과를 ' + format.toUpperCase() + '로 내려받는 중… 최대 5분·1,000,000행 · 조회 취소로 멈출 수 있습니다.', async () => {
    const response = await fetch('/api' + route('/export-stream'), {method: 'POST', headers: {'X-DB-Workbench': '1', 'Content-Type': 'application/json'},
      body: JSON.stringify({...tabQuery(tab), format, ...(tab.sort ? {sort: tab.sort} : {})})});
    if (!response.ok) {
      let text = '전체 내보내기를 시작하지 못했습니다.';
      try { text = (await response.json()).error || text; } catch { /* keep the generic message */ }
      throw new Error(text);
    }
    let blob: Blob;
    try { blob = await response.blob(); } catch {
      throw new Error('전체 내보내기가 중간에 멈춰 파일을 저장하지 않았습니다(조회 취소·5분 제한·1,000,000행 초과·연결 오류). 원인은 감사 기록에서 확인하세요.');
    }
    saveBlob(blob, (tab.table ? tab.table.name : 'db-workbench-result') + '-all-' + stamp() + '.' + format);
    notice('전체 결과를 ' + format.toUpperCase() + ' 파일로 저장했습니다' + (tab.filter ? ' (필터 적용)' : '') + '.');
  });
}

// ---- Request status line

let progressGeneration = 0, progressPoll: ReturnType<typeof setTimeout> | undefined, progressDismiss: ReturnType<typeof setTimeout> | undefined;

function beginProgress(inputType: string) {
  clearTimeout(progressPoll);
  clearTimeout(progressDismiss);
  const generation = ++progressGeneration, progressId = crypto.randomUUID(), cid = get().active!;
  const current = () => generation === progressGeneration && cid === get().active;
  async function poll() {
    try {
      const status = await api<{steps: {label: string}[]}>('/connections/' + encodeURIComponent(cid) + '/request-progress', {progressId});
      const label = status.steps.at(-1)?.label;
      if (current() && label) set(state => ({progress: state.progress && {...state.progress, label}}));
    } catch {
      // The original request remains authoritative if progress is unavailable.
    }
    if (current()) progressPoll = setTimeout(poll, 700);
  }
  progressPoll = setTimeout(poll, 250);
  set({progress: {state: 'pending', start: performance.now(), leaving: false,
    label: inputType === 'sql' ? 'SQL 실행 결과를 기다리는 중…' : '질문을 전달했습니다. AI 응답·실행 결과를 기다리는 중…'}});
  return progressId;
}

function endProgress(label: string, failed = false) {
  const generation = ++progressGeneration;
  clearTimeout(progressPoll);
  set(state => ({progress: state.progress && {...state.progress, state: failed ? 'error' : 'done', label}}));
  clearTimeout(progressDismiss);
  progressDismiss = setTimeout(() => {
    if (generation !== progressGeneration) return;
    set(state => ({progress: state.progress && {...state.progress, leaving: true}}));
    progressDismiss = setTimeout(() => { if (generation === progressGeneration) set({progress: null}); }, 200);
  }, 1800);
}

function clearProgress() {
  progressGeneration++;
  clearTimeout(progressPoll);
  clearTimeout(progressDismiss);
  set({progress: null});
}

// ---- Editor

// The selection, or else the statement under the cursor, in the active editor tab.
export function currentStatement() {
  const element = input();
  return SqlCompletion.statementAt(engine(), element.value, element.selectionStart, element.selectionEnd);
}

const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length;

function markRun(statement: Statement, label?: string, action?: {label: string; run: () => void}) {
  const text = input().value, a = lineOf(text, statement.from), b = lineOf(text, statement.to);
  set({editorRunInfo: {text: (label || (statement.selection ? '선택 영역' : '문장') + ' 실행') + ': ' + (a === b ? a + '행' : a + '–' + b + '행') + ' · ' + editor.sheets.title(), action}});
}

// Natural-language blocks run from the editor: the question's tab and position, so its final SQL (now, or after the
// right-hand conversation) is written under it. Kept per conversation for this session only.
interface Origin {tabId: string; question: string; near: number; turns: number}
const editorQuestions = new Map<string, Origin>();

function writeAnswer(origin: Origin, sql: string) {
  const at = new Date().toLocaleString('ko-KR', {month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false});
  const r = editor.sheets.writeBack(origin.tabId, origin.question, origin.near, sql, at + ' · ' + (origin.turns > 1 ? '대화 ' + origin.turns + '회' : '바로 생성'));
  if (r) set({editorRunInfo: {text: r.found ? 'AI SQL을 질문 아래에 적었습니다 · ' + r.tab + ' · 같은 질문을 다시 실행하면 이 SQL을 씁니다' : '질문을 찾지 못해 질문과 AI SQL을 ' + r.tab + ' 끝에 붙였습니다'}});
}

// Replace a range of the editor as one edit so ⌘/Ctrl+Z restores the original.
function replaceRange(from: number, to: number, text: string) {
  const element = input();
  element.focus();
  element.setSelectionRange(from, to);
  if (!document.execCommand('insertText', false, text)) element.setRangeText(text, from, to, 'end');
  editor.sheets.changed();
}

// History, generated SQL and templates go into the editor as a new block at the end of the tab; nothing runs.
export function loadEditor(text: string) {
  if (blocked(get())) return;
  editor.completion.close();
  set({inputChoice: false, selectedTable: null});
  switchToQuery();
  editor.sheets.insertBlock(text);
}

// Formatting only: the server pretty-prints in the connection's dialect and never validates or runs the SQL.
export async function formatRequest() {
  const element = input(), statement = currentStatement();
  if (blocked(get()) || !get().active) return;
  if (!statement) { notice('정렬할 SQL에 커서를 두거나 선택하세요.', true); return; }
  const before = element.value;
  try {
    const r = await api<{sql: string}>(route('/format'), {sql: statement.text});
    if (element.value !== before) return;
    if (r.sql === statement.text) { notice('이미 정렬된 SQL입니다.'); return; }
    replaceRange(statement.from, statement.to, r.sql);
    notice('SQL을 정렬했습니다. 실행하지 않았습니다. ⌘ / Ctrl + Z로 되돌릴 수 있습니다.');
  } catch (error) {
    notice(message(error), true);
  }
}

function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function saveSql() {
  const sql = input().value;
  if (!sql.trim()) { notice('저장할 내용이 없습니다.', true); return; }
  const name = editor.sheets.title().replace(/[\\/:*?"<>|]+/g, '_');
  saveBlob(new Blob([sql.endsWith('\n') ? sql : sql + '\n'], {type: 'application/sql;charset=utf-8'}), /\.sql$/i.test(name) ? name : name + '.sql');
  notice('“' + editor.sheets.title() + '” 탭을 .sql 파일로 저장했습니다.');
}

export function saveExport() {
  const output = activeResult()?.response?.export;
  if (output) saveBlob(new Blob([output.script], {type: 'application/sql;charset=utf-8'}), output.filename || 'db-workbench-export.sql');
}

// Cancel bypasses the server's connection lock; the running read then fails with a cancellation message.
export async function cancelQuery() {
  if (!get().busy || !get().active) return;
  try {
    const r = await api<{cancelled: number}>(route('/cancel-query'), {});
    notice(r.cancelled ? '조회 취소를 요청했습니다.' : '지금 실행 중인 DB 조회가 없습니다. AI 응답 등 다른 단계는 취소되지 않습니다.', !r.cancelled);
  } catch (error) {
    notice('조회를 취소하지 못했습니다: ' + message(error), true);
  }
}

// ---- Requests

export function performRequest(key: string, action: string, payload: Record<string, unknown> & {input: string; inputType?: string}, origin: Origin | null = null) {
  return runBusy(key, '요청을 처리하는 중… 필요한 대상 확인 후 최종 결과까지 이어갑니다.', async () => {
    resetOutput();
    switchToQuery();
    const text = payload.input, side = key === 'run-conversation';
    editor.conversation.begin(text, payload, side);
    const progressId = beginProgress(payload.inputType || '');
    try {
      const response = await api<Response>(route('/' + action), {...payload, progressId});
      editor.conversation.end();
      endProgress(response.needsInputType ? '입력 종류를 선택해 주세요.' : response.preview ? '변경 미리보기가 준비되었습니다.' : response.result ? '조회 결과가 도착했습니다.' : '답변이 도착했습니다.');
      if (response.needsInputType) { set({inputChoice: true}); notice(response.message); return; }
      if (response.inputType === 'natural' && response.message) {
        set(state => ({detail: state.detail && {...state.detail, messages: [...(state.detail.messages as unknown[] || []), {role: 'user', text, requestId: response.requestId}, response.message]}}));
        const conversationId = response.message.conversationId, question = origin || (side ? editorQuestions.get(conversationId) : null);
        if (question) {
          if (!origin) question.turns++;
          if (conversationId) editorQuestions.set(conversationId, question);
          if (response.message.sql) writeAnswer(question, response.formattedSql || response.message.sql);
        }
      }
      if (response.script) {
        if (response.results) showScriptResults(response, text);
        if (response.preview) {
          const skipped = response.script.skipped, reads = response.script.reads;
          showPreview(response.preview, null, {reads, label: text},
            (skipped.length ? ' DDL ' + skipped.length + '개 문장(' + skipped.map((x: {index: number}) => x.index + '번').join(', ') + ')은 실행하지 않습니다.' : '')
            + (reads.length ? ' 조회 ' + reads.length + '개는 적용 후 실행합니다.' : ''));
        }
        notice((response.preview ? '변경 ' + response.preview.statementCount + '개 문장의 미리보기입니다. 아직 적용하지 않았습니다.' : '조회 ' + response.results.length + '개를 실행했습니다.')
          + (response.script.skipped.length ? ' DDL ' + response.script.skipped.length + '개 문장은 실행하지 않았습니다.' : ''));
      } else if (response.result) {
        const tab = newResultTab(text);
        tab.requestId = response.requestId;
        displayResponse(response, tab);
      } else {
        if (response.inputType === 'natural') editor.conversation.show('conversation');
        if (response.preview) showPreview(response.preview);
        notice(response.historyWarning || (response.preview ? '변경 미리보기입니다. 아직 적용하지 않았습니다.' : '대화에 답변이 도착했습니다.'));
      }
      if (response.inputType === 'natural' && side) (document.getElementById('conversation-input') as HTMLTextAreaElement).value = '';
      editor.conversation.received(response);
    } catch (error) {
      endProgress('요청을 완료하지 못했습니다. 오류 안내를 확인해 주세요.', true);
      editor.conversation.end();
      if ((error as ApiError).inputType === 'natural' || payload.inputType === 'natural' || side) editor.conversation.fail(text, message(error));
      else editor.conversation.home(true);
      throw error;
    } finally {
      try { await refreshDetail(); } catch (error) { notice('대화와 히스토리를 갱신하지 못했습니다: ' + message(error), true); }
    }
  });
}

// "INSERT 텍스트로 보여줘" for an existing INSERT result: shown locally, without a new query or AI call.
function presentExistingExport(text: string, side: boolean) {
  // Deliberately narrow: conditions, targets, edits and new extraction requests follow the normal workflow.
  const asked = text.trim().replace(/[.!?。！？]+$/, '').replace(/\s+/g, ' ');
  if (!/^(?:(?:이|그|저|현재|기존|생성된) (?:결과|INSERT(?: 쿼리)?|쿼리)(?:를|을)? )?(?:INSERT(?: 쿼리)?(?:를|을)? )?(?:텍스트|코드 ?블록)(?:로|으로) (?:뽑아줘|보여줘|줘|출력해줘|복사하게 보여줘)$/.test(asked)) return false;
  const context = side ? editor.conversation.context : null, state = get();
  let tab: ResultTab | undefined;
  if (side) {
    if (context!.resultTabId) tab = state.resultTabs.find(t => t.id === context!.resultTabId);
    else if (context!.contextRequestId) {
      const matches = state.resultTabs.filter(t => t.requestId === context!.contextRequestId && t.connectionId === state.active && t.response?.export);
      if (matches.length === 1) tab = matches[0];
    }
  } else if (!state.mainFresh) tab = activeResult();
  if (tab && !tab.response?.export) {
    if (!asked.includes('INSERT')) return false;
    tab = undefined;
  }
  const error = validExportTab(tab) ? null : '참조할 INSERT 결과가 없거나 대상이 변경되었습니다. 사용할 INSERT 결과에서 “이 결과로 이어서 질문”을 선택하세요.';
  editor.conversation.presentExport(text, error ? null : tab!.id, error);
  notice(error || '기존 INSERT 원문을 표시했습니다. 새 조회나 AI 호출은 하지 않았습니다.', Boolean(error));
  return true;
}

export function submitRequest(inputType = 'auto', side = false, text: string | null = null, origin: Origin | null = null): Promise<void> | void {
  const state = get();
  if (blocked(state)) return;
  if (!hasScopes(state)) { notice('탐색기에서 조회할 DB 또는 스키마를 먼저 선택하세요.', true); return; }
  let value = side ? (document.getElementById('conversation-input') as HTMLTextAreaElement).value : text;
  const revision = state.detail!.connection.revision;
  if (value === null) {
    const statement = currentStatement();
    if (!statement) { notice('실행할 문장이 없습니다. 커서를 문장 안에 두거나 실행할 부분을 선택하세요.', true); return; }
    value = statement.text;
    const from: Origin = {tabId: editor.sheets.activeId(), question: value, near: statement.from, turns: 1};
    origin = from;
    // A question that already has its AI SQL right below it runs that SQL (as edited) without calling the AI.
    const saved = inputType === 'auto' && editor.sheets.answerAfter(input().value, value, statement.to);
    if (saved) {
      markRun(saved, '저장된 AI SQL 실행 · AI 호출 없음', {label: 'AI에 새로 질문', run: () => submitRequest('natural', false, from.question, {...from, turns: 1})});
      return performRequest('run-request', 'execute', {input: saved.text, provider: state.provider, inputType: 'sql', connectionRevision: revision, contextRequestId: null, viewContext: null});
    }
    markRun(statement);
  }
  if (inputType !== 'sql' && presentExistingExport(value, side)) return;
  const context = side ? editor.conversation.context : {contextRequestId: null, viewContext: inputType !== 'sql' && !state.mainFresh ? currentView() : null};
  set({selectedTable: null});
  return performRequest(side ? 'run-conversation' : 'run-request', 'execute', {input: value, provider: state.provider, inputType: side ? 'natural' : inputType,
    connectionRevision: revision, contextRequestId: context.contextRequestId, viewContext: context.viewContext}, side ? null : origin);
}

// EXPLAIN without ANALYZE: the server validates the SQL like a read and returns the optimizer plan in a new tab.
export function explainRequest() {
  const statement = currentStatement(), sql = statement?.text || '';
  if (blocked(get())) return;
  if (!sql) { notice('실행 계획을 볼 조회 SQL에 커서를 두거나 선택하세요.', true); return; }
  markRun(statement!);
  if (!hasScopes(get())) { notice('탐색기에서 조회할 DB 또는 스키마를 먼저 선택하세요.', true); return; }
  return runBusy('explain-request', '실행 계획을 확인하는 중… 조회는 실행하지 않습니다.', async () => {
    resetOutput();
    switchToQuery();
    const tab = newResultTab(sql);
    tab.scriptLabel = '실행 계획 ' + tab.number;
    tab.title = tab.scriptLabel;
    try {
      const result = await api<Response>(route('/explain'), {sql});
      tab.gridWidths = result.columns.map(() => result.columns.length === 1 ? 900 : 160);
      tab.response = {inputType: 'sql', sql: result.sql, formattedSql: result.sql, result, explain: true};
      tab.status = 'success';
      touchResults();
      notice('실행 계획입니다. 조회는 실행하지 않았습니다.');
    } catch (error) {
      tab.status = 'error';
      tab.error = message(error);
      touchResults();
      throw error;
    }
  });
}

// Whole tab as one script (reads run, writes preview together); larger tabs go through the .sql file path.
export function runScript() {
  if (blocked(get())) return;
  const text = input().value;
  // Same statement boundaries as ⌘/Ctrl+Enter (`;` or a blank line), sent as one `;`-separated script.
  const sql = SqlCompletion.statementRanges(engine(), text).map(r => text.slice(r.from, r.to)).join(';\n');
  if (!sql) { notice('실행할 내용이 없습니다.', true); return; }
  set({editorRunInfo: {text: '전체 실행: ' + editor.sheets.title()}});
  if (sql.length <= 20000) return submitRequest('sql', false, sql);
  return performRequest('run-script', 'script-file', {input: '[편집기 탭] ' + editor.sheets.title(), sql, filename: editor.sheets.title() + '.sql', inputType: 'sql',
    connectionRevision: get().detail!.connection.revision});
}

export function openSqlFile() {
  if (blocked(get())) return;
  if (!hasScopes(get())) { notice('탐색기에서 조회할 DB 또는 스키마를 먼저 선택하세요.', true); return; }
  const picker = document.getElementById('sql-file-input') as HTMLInputElement;
  picker.value = '';
  picker.click();
}

export async function sqlFileChosen(picker: HTMLInputElement) {
  const file = picker.files?.[0];
  if (!file) return;
  if (file.size > 2 * 1024 * 1024) { notice('SQL 파일은 2MB까지 실행할 수 있습니다.', true); return; }
  const sql = await file.text();
  picker.value = '';
  // Files that fit a tab open for editing; larger ones run directly (preview before any write).
  if (sql.length <= 200000) {
    if (editor.sheets.add(file.name.replace(/\.sql$/i, ''), sql)) notice(file.name + '을 새 편집기 탭으로 열었습니다. 아직 실행하지 않았습니다.');
    return;
  }
  return performRequest('open-sql-file', 'script-file', {input: '[SQL 파일] ' + file.name, sql, filename: file.name, inputType: 'sql', connectionRevision: get().detail!.connection.revision});
}

// "새 질문": the next request ignores the current result; "현재 결과 참조" undoes that.
export function startFreshQuestion() {
  if (blocked(get())) return;
  set({mainFresh: true});
  editor.conversation.reset();
  input().focus();
}

export function useCurrentResult() {
  if (blocked(get())) return;
  set({mainFresh: false});
  input().focus();
}

// ---- Explorer

export function browseTable(table: Table, key: string) {
  if (blocked(get())) return;
  set({selectedTable: table});
  return runBusy(key, '테이블의 처음 500행을 읽는 중…', async () => {
    resetOutput();
    switchToQuery();
    const tab = newResultTab(table.schema + '.' + table.name, table);
    try {
      const response = await api<Response>(route('/browse'), {schema: table.schema, table: table.name});
      tab.input = response.sql;
      displayResponse(response, tab);
      editor.conversation.received(response);
    } catch (error) {
      tab.status = 'error';
      tab.error = message(error);
      touchResults();
      throw error;
    } finally {
      try { await refreshDetail(); } catch (error) { notice('히스토리를 갱신하지 못했습니다: ' + message(error), true); }
    }
  });
}

export async function browseExplorerTable(connectionId: string, table: Table, key: string) {
  if (blocked(get())) return;
  if (get().active !== connectionId) await selectConnection(connectionId);
  // A failed switch must never run the other connection's table on the old target.
  const state = get();
  if (state.active !== connectionId || blocked(state)) return;
  const current = (state.detail?.schema?.tables || []).find(t => t.schema === table.schema && t.name === table.name);
  if (!current || !state.detail!.connection.allowedSchemas.includes(current.schema)) {
    notice('테이블 목록이 변경되었습니다. 목록을 갱신한 뒤 다시 선택하세요.', true);
    return;
  }
  return browseTable(current, key);
}

// Reloads a browsed table's first 500 rows into its own tab.
export async function refreshTable() {
  const tab = activeResult();
  if (!tab?.table || blocked(get())) return;
  if (tab.connectionId !== get().active) {
    await selectConnection(tab.connectionId);
    if (get().active !== tab.connectionId || get().activeResultId !== tab.id) return;
  }
  const c = get().detail!.connection, table = tab.table;
  tab.connectionRevision = c.revision;
  tab.connectionName = c.name;
  tab.editStale = false;
  tab.grid?.discard();
  if (tab.response?.result?.edit) delete tab.response.result.edit;
  set({selectedTable: table});
  await runBusy('refresh-table', '테이블의 처음 500행을 읽는 중…', async () => {
    tab.status = 'loading';
    touchResults();
    try {
      const response = await api<Response>(route('/browse'), {schema: table.schema, table: table.name});
      input().value = response.sql;
      tab.input = response.sql;
      displayResponse(response, tab);
      editor.conversation.received(response);
    } catch (error) {
      tab.status = 'error';
      tab.error = message(error);
      touchResults();
      throw error;
    } finally {
      try { await refreshDetail(); } catch (error) { notice('히스토리를 갱신하지 못했습니다: ' + message(error), true); }
    }
  });
}

// One validated COUNT(*) query on the table's connection.
export async function countTableRows(connectionId: string, table: Table, sql: string) {
  if (!await useTableConnection(connectionId)) return;
  return runBusy('count-table', table.schema + '.' + table.name + ' 행 수를 세는 중…', async () => {
    const result = await api<{rows?: unknown[][]}>(route('/query'), {sql}), count = result.rows?.[0]?.[0];
    notice(table.schema + '.' + table.name + ': ' + (count === null || count === undefined ? '?' : BigInt(count as string).toLocaleString()) + '행 (지금 기준)');
  });
}

// Templates only fill the editor; nothing runs until the user presses 실행.
export async function fillTableSql(connectionId: string, kind: string, sql: string) {
  if (!await useTableConnection(connectionId)) return;
  editor.sheets.insertBlock(sql);
  notice(kind + ' 문을 편집기 끝에 넣었습니다. 아직 실행하지 않았습니다.' + (kind === 'SELECT' ? '' : ' ? 자리를 실제 값으로 바꾼 뒤 실행하세요.'));
}
