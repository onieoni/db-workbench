import {useEffect, useRef, useState, type KeyboardEvent} from 'react';
import {api} from '../../api';
import {ResultGrid, type GridOptions} from '../../legacy';
import {activateResultTab, cancelQuery, countRows, currentView, discardGridPrompt, downloadAll, downloadResult, editor, explainRequest, filterByValue, formatRequest,
  loadEditor, openSqlFile, pageResult, performRequest, previewGrid, referenceItems, refreshTable, removeResultTab, requery, runScript, saveExport, saveSql, sortable, sortResult, sqlFileChosen,
  startFreshQuestion, submitRequest, useCurrentResult, validExportTab} from '../../query';
import {attachDocuments, attachMemory, paintThreads, renderMemoryRequests, updateDocuments, updateMemory} from '../../knowledge';
import {importFileChosen} from '../../tools';
import {SqlCompletion} from '../../sqlCompletion';
import {refreshDetail} from '../../connections';
import {activeResult, blocked, engineName, formatDate, get, hasScopes, NO_MODEL_HINT, noModel, notice, runBusy, savePreference, set, touchResults, useStore, type AppState, type ResultTab} from '../../store';
import {Button, Badge, EmptyState, IconButton} from '../ui';

// Data 조회: result tabs above, the SQL editor below, conversation and request history on the right. The editor, the
// result grid and the conversation panel are plain-script modules (dbworkbench/static), hosted on these elements;
// React renders the rest. The markup stays structurally fixed because those modules own parts of it.

const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

// Cells are editable on the current revision of a connection that allows writes; drafts go to previewGrid().
const gridOptions = (tab: ResultTab, data: {explain?: boolean; source?: unknown}): GridOptions => ({
  sort: sortable(tab) ? column => sortResult(tab, column) : null,
  filterValue: sortable(tab) && !data.explain ? (column, value, exclude) => filterByValue(tab, column, value, exclude) : null,
  references: data.source ? row => referenceItems(tab, row) : null,
  record: r => set({record: {tab, r}}),
  canEdit: () => {
    const state = get();
    return tab.connectionId === state.active && tab.connectionRevision === state.detail?.connection.revision && Boolean(state.detail?.connection.allowWrites) && !tab.editStale;
  },
  blocked: () => blocked(get()), notice, preview: previewGrid,
});

function renderTable(target: HTMLElement, data: {columns?: (string | {name: string})[]; rows?: unknown[][]; rowCount?: number; explain?: boolean; source?: unknown}, tab: ResultTab) {
  if (data.rows?.length) { ResultGrid.render(target, data, tab, gridOptions(tab, data)); return; }
  const make = (tag: string, text?: string, className?: string) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    if (className) element.className = className;
    return element;
  };
  if (!data.columns?.length) { target.replaceChildren(make('div', data.rowCount ? '결과 ' + data.rowCount + '행' : '조회 결과가 없습니다.', 'empty')); return; }
  const table = make('table'), head = make('tr');
  for (const column of data.columns) head.append(make('th', typeof column === 'string' ? column : column.name));
  const thead = make('thead');
  thead.append(head);
  table.append(thead, make('tbody'));
  target.replaceChildren(table, make('div', '조건에 맞는 행이 없습니다.', 'empty'));
}

// The active tab's rows; the grid keeps its own state on the tab.
function paintResults(state: AppState) {
  const target = byId('results'), tab = activeResult(state);
  target.gridFinish?.();
  target.gridUpdate = null;
  target.gridFinish = null;
  const empty = (text: string) => { const element = document.createElement('div'); element.className = 'empty'; element.textContent = text; target.replaceChildren(element); };
  target.classList.toggle('explain-result', Boolean(tab?.response?.explain));
  if (!state.active && !tab) return empty('테이블을 선택하거나 SQL·자연어로 요청해 보세요.');
  if (!tab) return empty('조회할 때마다 새 결과 탭이 열립니다.');
  if (tab.status === 'loading') return empty('요청을 처리하는 중…');
  if (tab.status === 'error') return empty(tab.error || '');
  const response = tab.response;
  if (!response.result) return empty(response.hasPreview ? '변경 미리보기 요청입니다. 다시 실행하면 새 미리보기를 확인할 수 있습니다.' : '실행된 조회는 없습니다. 아래 답변을 확인해 주세요.');
  renderTable(target, response.result, tab);
}

function syncCompletion(state: AppState) {
  const index = SqlCompletion.buildIndex({connection: state.detail?.connection || {}, schema: state.detail?.schema || {}, dialectProfile: state.detail?.dialect});
  editor.completion.setIndex(index);
  editor.highlight.setKeywords(index.keywords);
}

// ---- Layout

// Right-hand panel: conversation or history, or closed (the results get the width). Saved in the app preferences.
export function setSide(mode: string | null, persist = true) {
  set(state => ({sidePanel: mode, lastSide: mode || state.lastSide}));
  if (persist) savePreference({sidePanel: mode}, '화면 설정을 저장하지 못했습니다');
}

// Sticky only pins when content is taller than the screen, so the query column is stretched to the viewport and the
// composer sits at its bottom. Default result height ends just above the composer so its resize grip stays reachable;
// a user drag sets an inline height and wins. On one-screen desktops CSS flex sizes the grid, so measured heights clear.
const oneScreen = matchMedia('(min-width: 901px) and (min-height: 560px)');
export function fitResults() {
  const column = document.querySelector<HTMLElement>('.query-column'), results = byId('results'), composer = byId('composer-home');
  if (!column?.offsetParent) return;
  if (oneScreen.matches) { column.style.minHeight = ''; results.style.removeProperty('--results-fit'); return; }
  const minHeight = Math.max(0, Math.floor(window.innerHeight - (column.getBoundingClientRect().top + window.scrollY))) + 'px';
  if (column.style.minHeight !== minHeight) column.style.minHeight = minHeight;
  if (results.style.height || !results.offsetParent) return;
  const fit = Math.max(160, Math.floor(window.innerHeight - composer.offsetHeight - (results.getBoundingClientRect().top + window.scrollY) - 12)) + 'px';
  if (results.style.getPropertyValue('--results-fit') !== fit) results.style.setProperty('--results-fit', fit);
}

function useLayout() {
  const side = useStore(state => state.sidePanel);
  // conversation.js also sets classes on this element, so the open state is a class toggle, not a React className.
  useEffect(() => {
    byId('query-work-grid').classList.toggle('side-closed', !side);
    fitResults();
  }, [side]);
  useEffect(() => {
    const observer = new ResizeObserver(() => fitResults());
    observer.observe(document.querySelector('main')!);
    window.addEventListener('resize', fitResults);
    oneScreen.addEventListener('change', fitResults);
    return () => { observer.disconnect(); window.removeEventListener('resize', fitResults); oneScreen.removeEventListener('change', fitResults); };
  }, []);
}

// A resize bar: drag or arrow keys, clamped, saved as a layout preference when released. `measure` is the current size.
function useResizer({min, max, measure, apply, step, save, keys}: {
  min: number; max: () => number; measure: () => number; apply: (value: number) => void; step: (key: string) => number;
  save: (value: number) => void; keys: string[];
}) {
  const [value, setValue] = useState<number>();
  const drag = useRef<{start: number; size: number} | null>(null);
  const clamp = (v: number) => Math.round(Math.max(min, Math.min(max(), v)));
  const set = (v: number, persist: boolean) => { const next = clamp(v); apply(next); setValue(next); if (persist) save(next); };
  return {
    value, set,
    handlers: (axis: 'x' | 'y', direction: 1 | -1) => ({
      'aria-valuenow': value,
      onPointerDown: (event: React.PointerEvent<HTMLElement>) => {
        if (event.button !== 0) return;
        drag.current = {start: axis === 'x' ? event.clientX : event.clientY, size: measure()};
        event.currentTarget.setPointerCapture(event.pointerId);
        event.preventDefault();
      },
      onPointerMove: (event: React.PointerEvent) => { if (drag.current) set(drag.current.size + direction * ((axis === 'x' ? event.clientX : event.clientY) - drag.current.start), false); },
      onPointerUp: (event: React.PointerEvent) => {
        if (!drag.current) return;
        set(drag.current.size + direction * ((axis === 'x' ? event.clientX : event.clientY) - drag.current.start), true);
        drag.current = null;
      },
      onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
        if (!keys.includes(event.key)) return;
        event.preventDefault();
        set(measure() + step(event.key), true);
      },
    }),
  };
}

// Right panel width: drag the bar left of the panel or use ← →.
function useSideWidth() {
  const saved = useStore(state => state.preferences.sidePanelWidth);
  const resizer = useResizer({
    min: 260, max: () => Math.max(260, Math.min(900, Math.floor(window.innerWidth * .5))), keys: ['ArrowLeft', 'ArrowRight'],
    measure: () => byId('request-side-panel').getBoundingClientRect().width,
    apply: width => { const grid = byId('query-work-grid'); grid.style.setProperty('--side-width', width + 'px'); grid.classList.add('side-sized'); },
    step: key => key === 'ArrowLeft' ? 24 : -24,
    save: width => savePreference({sidePanelWidth: width}, '오른쪽 패널 너비를 저장하지 못했습니다'),
  });
  useEffect(() => { if (saved) resizer.set(saved, false); }, [saved]);
  return resizer.handlers('x', -1);
}

// Editor height: drag the bar under the editor or use ↑ ↓; Enter, double click or 결과 크게 shrinks it to its minimum
// to give the results the room, and the same brings the last height back.
const EDITOR_MIN = 96;
function useEditorHeight() {
  const saved = useStore(state => state.preferences.editorHeight);
  const restore = useRef<number | null>(null);
  const measure = () => byId('request-input').getBoundingClientRect().height;
  const resizer = useResizer({
    min: EDITOR_MIN, max: () => Math.max(EDITOR_MIN, Math.min(1200, window.innerHeight - 260)), keys: ['ArrowUp', 'ArrowDown'], measure,
    apply: height => document.querySelector<HTMLElement>('.query-column')!.style.setProperty('--editor-height', height + 'px'),
    step: key => key === 'ArrowDown' ? 24 : -24,
    save: height => savePreference({editorHeight: height}, '편집기 높이를 저장하지 못했습니다'),
  });
  useEffect(() => { if (saved) resizer.set(saved, false); }, [saved]);
  const toggle = () => {
    const height = measure();
    if (height > EDITOR_MIN + 4) { restore.current = height; resizer.set(EDITOR_MIN, true); }
    else resizer.set(restore.current || Math.round(window.innerHeight * .22), true);
  };
  const handlers = resizer.handlers('y', 1);
  return {
    splitter: {...handlers, onDoubleClick: toggle, onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key === 'Enter') { event.preventDefault(); toggle(); return; }
      handlers.onKeyDown(event);
    }},
    collapsed: resizer.value !== undefined && resizer.value <= EDITOR_MIN + 4,
    toggle,
  };
}

// Diagnostics of a request, drawn by diagnostics.js (text only).
function Diagnostics({value}: {value: unknown}) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const node = window.RequestDiagnostics.render(value);
    ref.current!.replaceChildren(...(node ? [node] : []));
  }, [value]);
  // A layout-neutral host, so the block sits in the entry as on the previous page.
  return <span ref={ref} style={{display: 'contents'}} />;
}

interface RequestEntry {
  id: string; at: string; input: string; inputType: string; status: string; provider?: string; connectionRevision: number;
  error?: string; sql?: string; formattedSql?: string; diagnostics?: unknown;
}

const STATUSES: Record<string, string> = {success: '완료', error: '실패', preview: '변경 미리보기', pending: '처리 상태 미확인'};

// Requests of the query target, newest first. Loading puts the text into the editor; nothing runs.
function RequestHistory() {
  const entries = useStore(state => state.detail?.requests as RequestEntry[] | undefined) || [];
  const revision = useStore(state => state.detail?.connection.revision);
  const providers = useStore(state => state.providers);
  const isBlocked = useStore(blocked);
  const busyKey = useStore(state => state.busyKey);
  if (!entries.length) return <div id="request-history" inert={isBlocked}><EmptyState>{'SQL이나 자연어 요청을 실행하면\n여기에 기록됩니다.'}</EmptyState></div>;
  return (
    <div id="request-history" inert={isBlocked}>
      {[...entries].reverse().map(e => {
        const changed = e.connectionRevision !== revision, replayKey = 'replay:' + e.id;
        return (
          <div key={e.id + e.at} className="request-entry">
            <button className="request-load" title="원문을 입력창에 불러오기" onClick={() => {
              if (blocked(get())) return;
              loadEditor(e.input);
              if (e.provider && providers[e.provider]) set({provider: e.provider});
              notice(changed ? '원문을 불러왔습니다. 연결 설정이 변경된 기록이므로 대상 DB를 확인한 뒤 실행하세요.' : '원문을 입력창에 불러왔습니다. 실행 버튼을 누르면 조회합니다.');
            }}>
              <small>{formatDate(e.at) + ' · ' + (e.inputType === 'natural' ? '자연어' : 'SQL') + ' · ' + (STATUSES[e.status] || e.status)}</small>
              <span className="request-text">{e.input}</span>
            </button>
            {e.diagnostics !== undefined && e.diagnostics !== null && <Diagnostics value={e.diagnostics} />}
            {e.inputType === 'natural' && (
              <Button variant="quiet" disabled={changed || busyKey === replayKey}
                onClick={() => { if (!blocked(get())) performRequest(replayKey, 'replay', {requestId: e.id, input: e.input}); }}>
                {busyKey === replayKey ? '처리 중…' : '당시 문맥으로 재실행'}
              </Button>
            )}
            {changed && <small>연결 설정 변경됨 · 복사 후 대상을 확인하세요.</small>}
            {e.error && <p className="error">{e.error}</p>}
            {e.inputType === 'natural' && e.sql && (
              <details>
                <summary>당시 생성된 SQL</summary>
                <button type="button" className="history-sql-load" aria-label="당시 생성된 SQL을 입력창으로 가져오기" onClick={() => {
                  if (blocked(get())) return;
                  loadEditor(e.formattedSql || e.sql!);
                  notice(changed ? 'SQL을 불러왔습니다. 연결 설정이 변경된 기록이므로 대상 DB를 확인한 뒤 실행하세요.' : 'SQL을 입력창에 불러왔습니다. 실행 버튼을 누르면 조회합니다.');
                }}>
                  <pre>{e.formattedSql || e.sql}</pre>
                  <span className="history-sql-hint">↙ 클릭하여 입력창으로 가져오기</span>
                </button>
              </details>
            )}
          </div>
        );
      })}
    </div>
  );
}

// The editor, completion, highlighting and the conversation panel attach once; they follow the store from then on.
function useHostedModules() {
  useEffect(() => {
    if (editor.sheets) return;
    const input = byId<HTMLTextAreaElement>('request-input');
    const engine = () => get().detail?.connection.engine || 'mariadb';
    editor.sheets = window.Worksheets.attach({input, strip: byId('worksheet-tabs'), notice, engine,
      save: (id, body) => api('/connections/' + encodeURIComponent(id) + '/worksheets', body)});
    editor.completion = window.EditorCompletion.attach(input, byId('sql-completion'), byId('sql-suggestions'));
    editor.highlight = window.EditorHighlight.attach(input, byId('editor-highlight'), engine);
    editor.conversation = window.ConversationPanel.attach({
      onLayout: () => {},
      onShow: mode => { if (get().sidePanel !== mode) setSide(mode); },
      onResult: id => {
        const state = get(), tab = state.resultTabs.find(t => t.id === id);
        if (blocked(state) || (tab && tab.connectionId !== state.active)) return;
        set({activeResultId: id});
      },
      onNew: startFreshQuestion,
    });
    attachMemory();
    attachDocuments();
    syncCompletion(get());
    paintResults(get());
    // The browser tests reach these by name, as on the previous page where they were globals (test seam only).
    Object.assign(window, {
      activeResult: () => activeResult(),
      syncConversation: () => editor.conversation.update(get().detail, get().resultTabs, activeResult()),
      conversation: editor.conversation,
      renderResultTabs: touchResults,
      ResultGrid,
    });
    let resultKey: string | null = null;
    return useStore.subscribe((state, prev) => {
      const detail = state.detail, before = prev.detail;
      if (detail?.connection !== before?.connection || detail?.schema !== before?.schema || detail?.dialect !== before?.dialect) syncCompletion(state);
      if (detail !== before || state.resultTabs !== prev.resultTabs || state.activeResultId !== prev.activeResultId) {
        updateDocuments();
        updateMemory();
        editor.conversation.update(detail, state.resultTabs, activeResult(state));
        renderMemoryRequests();
        paintThreads();
        // Switching to another result drops "새 질문".
        const tab = activeResult(state), key = tab && (currentView() || validExportTab(tab)) ? tab.id + ':' + tab.connectionRevision : null;
        if (key !== resultKey) { resultKey = key; if (state.mainFresh) set({mainFresh: false}); }
      }
      if (state.resultTabs !== prev.resultTabs || state.activeResultId !== prev.activeResultId || state.active !== prev.active) paintResults(state);
      if (blocked(state) !== blocked(prev) || detail !== before) {
        editor.conversation.setBlocked(blocked(state));
        if (blocked(state)) editor.completion.close();
        byId('results').gridUpdate?.();
      }
      // The conversation panel owns this button's disabled state; without a model it stays off.
      if (noModel(state)) {
        const run = byId<HTMLButtonElement>('run-conversation');
        run.disabled = true;
        run.title = NO_MODEL_HINT;
      }
    });
  }, []);
}

function ResultTabs() {
  const tabs = useStore(state => state.resultTabs);
  const active = useStore(state => state.activeResultId);
  const isBlocked = useStore(blocked);
  const detailName = useStore(state => state.detail?.connection.name || '');
  const ref = useRef<HTMLDivElement>(null);
  // Keep the active tab in view.
  useEffect(() => {
    const root = ref.current!, current = root.querySelector('.result-tab.active');
    if (!current) return;
    const a = current.getBoundingClientRect(), r = root.getBoundingClientRect();
    if (a.right > r.right) root.scrollLeft += a.right - r.right;
    else if (a.left < r.left) root.scrollLeft -= r.left - a.left;
  }, [tabs, active]);
  const multiple = tabs.some(t => t.connectionId !== tabs[0]?.connectionId);
  const close = async (tab: ResultTab) => {
    if (blocked(get()) || !discardGridPrompt(tab)) return;
    const index = get().resultTabs.findIndex(t => t.id === tab.id);
    if (index < 0) return;
    const wasActive = get().activeResultId === tab.id, remaining = get().resultTabs.filter(t => t.id !== tab.id);
    removeResultTab(tab.id);
    if (wasActive) {
      const fallback = remaining[Math.min(index, remaining.length - 1)]?.id;
      if (fallback) await activateResultTab(fallback);
    } else if (get().activeResultId) byId(get().activeResultId!)?.focus();
  };
  return (
    <div id="result-tabs" role="tablist" aria-label="조회 결과 탭" ref={ref} inert={isBlocked}>
      {tabs.map(t => {
        const kind = t.table ? 'table' : t.response?.inputType || 'query', selected = t.id === active;
        const label = t.table ? t.table.name : t.scriptLabel || (kind === 'natural' ? t.input.replace(/\s+/g, ' ').trim() : '조회 ' + t.number);
        const context = (t.table ? t.table.schema : kind === 'natural' ? '자연어' : 'SQL 쿼리') + (multiple ? ' · ' + (t.connectionName || t.connectionId) : '');
        return (
          <div key={t.id} className={'result-tab' + (selected ? ' active' : '')} data-kind={kind}>
            <button className="result-tab-select" id={t.id} role="tab" aria-controls="result-panel" aria-selected={selected} tabIndex={selected ? 0 : -1}
              aria-label={t.title + (t.status === 'loading' ? ' · 처리 중' : t.status === 'error' ? ' · 실패' : '')}
              title={(t.connectionName || detailName) + ' · ' + t.title + '\n' + (t.input || '')}
              onClick={() => { if (!blocked(get())) activateResultTab(t.id); }}
              onKeyDown={event => {
                if (blocked(get())) return;
                const all = get().resultTabs, index = all.indexOf(t), count = all.length;
                const next = ({ArrowRight: (index + 1) % count, ArrowLeft: (index + count - 1) % count, Home: 0, End: count - 1} as Record<string, number>)[event.key];
                if (next === undefined) return;
                event.preventDefault();
                activateResultTab(all[next].id);
              }}>
              <span className="result-tab-icon" aria-hidden="true">{kind === 'table' ? '▦' : kind === 'natural' ? '◇' : 'SQL'}</span>
              <span className="result-tab-labels"><span className="result-tab-name">{label}</span><small className="result-tab-context">{context}</small></span>
              {(t.status === 'loading' || t.status === 'error') && <span className="result-tab-status">{t.status === 'loading' ? '…' : '!'}</span>}
            </button>
            <button className="close-result-tab" aria-label={t.title + ' 탭 닫기'} onClick={() => close(t)}>×</button>
          </div>
        );
      })}
    </div>
  );
}

// The pager under the grid says where the next rows are, so the status only gives the range.
function resultMeta(tab: ResultTab) {
  const result = tab.response.result, offset = result.offset || 0, count = result.rowCount ?? result.rows?.length ?? 0;
  let meta = offset || result.truncated ? (count ? (offset + 1) + '–' + (offset + count) : '0') + '행' : count + '행';
  if (tab.totalRows != null) meta += ' · 전체 ' + BigInt(tab.totalRows).toLocaleString() + '행';
  if (tab.filter) meta += ' · 필터 적용';
  if (tab.table) meta += tab.sort ? ' · 정렬 적용' : tab.table.primaryKey?.length ? ' · 기본키 순' : ' · 순서 미지정';
  return meta;
}

function editHint(tab: ResultTab, allowWrites: boolean) {
  const response = tab.response, result = response.result;
  if (response.export) return (response.export.migration ? 'DDL + INSERT · ' : '') + response.export.tables.map((t: {schema: string; table: string; rowCount: number}) => t.schema + '.' + t.table + ' ' + t.rowCount + '행').join(' · ')
    + ' · 파일 생성만 완료, DB 미적용 · 대상 DB의 제약·실행 순서·시퀀스는 별도 확인';
  if (result.explain) return 'DB 최적화기의 실행 계획 · 조회는 실행하지 않았습니다 · ANALYZE(실제 실행)는 사용하지 않습니다';
  if (result.edit) return '더블클릭 / F2 셀에서 편집 · ⤢ 또는 ⌘/Ctrl+Shift+Enter 크게 편집 · 방향키 / Tab / Enter 이동 · Shift 범위 선택 · 복사·붙여넣기 · 우클릭으로 행 삭제·추가 · PK 수정 가능 · ⌘/Ctrl+S 또는 ⌘/Ctrl+Enter 셀 변경 즉시 저장 · 행 추가·삭제는 미리보기 후 적용';
  if (tab.editStale) return '변경 전 조회 결과입니다. 다시 조회하면 셀을 수정할 수 있습니다.';
  return allowWrites ? '셀 수정은 기본키가 있는 단일 테이블 SELECT * 결과에서 지원합니다.' : '읽기 전용 · 연결 설정에서 데이터 변경을 허용할 수 있습니다.';
}

// A 16px line icon for the result toolbar buttons.
const Icon = ({d}: {d: string}) => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
);

// Parts of the result heading that follow the active tab.
function useResultHeader() {
  useStore(state => state.resultTabs);
  const tab = useStore(state => activeResult(state));
  const connection = useStore(state => state.detail?.connection);
  const busyKey = useStore(state => state.busyKey);
  const response = tab?.status === 'success' ? tab.response : null, result = response?.result;
  const migration = Boolean(response?.export?.migration), saveLabel = migration ? '마이그레이션 .sql 저장' : 'INSERT .sql 저장';
  const offset = result?.offset || 0;
  const pager = Boolean(result && !response.export && tab!.sql && (offset || result.truncated));
  const continueHidden = !tab?.response?.result || tab.response.explain || !connection || tab.connectionId !== connection.id || tab.connectionRevision !== connection.revision;
  const hint = result ? editHint(tab!, Boolean(connection?.allowWrites)) : '';
  const whole = Boolean(result && sortable(tab) && !response.explain);
  const counting = busyKey === 'count-rows', meta = result ? resultMeta(tab!) : '';
  return {
    // The native select stays the control (keyboard, option groups); the icon and chevron are drawn over it.
    download: (
      <span className="result-download" hidden={!result?.columns?.length}>
        <Icon d="M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4" />
        <svg className="result-download-chevron" viewBox="0 0 24 24" width="10" height="10" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
        <select id="result-download" aria-label="결과 다운로드" title="현재 결과 탭의 행을 파일로 저장" value=""
          onChange={event => { const format = event.target.value; if (format.startsWith('all-')) downloadAll(format.slice(4)); else if (format) downloadResult(format); }}>
          <option value="">다운로드…</option>
          <optgroup label="불러온 행">
            <option value="csv">CSV</option>
            <option value="xlsx">Excel (XLSX)</option>
            <option value="json">JSON</option>
          </optgroup>
          <optgroup id="download-all" label="전체 결과 (모든 행)" hidden={!whole}>
            <option value="all-csv" disabled={!whole}>전체 CSV</option>
            <option value="all-json" disabled={!whole}>전체 JSON</option>
          </optgroup>
        </select>
      </span>
    ),
    count: (
      <IconButton id="count-rows" label={counting ? '전체 행 수 세는 중' : '전체 행 수 세기'} title="필터를 포함한 전체 결과의 행 수 (COUNT)" onClick={countRows}
        hidden={!whole || tab!.totalRows != null || !(result.truncated || result.offset)} disabled={counting} aria-busy={counting}>
        <Icon d="M18 5H6l6 7-6 7h12" />
      </IconButton>
    ),
    // The active result tab already shows the name; only an export result shows it here, beside its .sql save button.
    exportResult: Boolean(response?.export),
    title: <h2 id="result-title">{tab?.title || '조회 결과'}</h2>,
    exportButton: (
      <Button variant="quiet" className="export-download" id="export-download" title={saveLabel} aria-label={saveLabel} hidden={!response?.export} onClick={saveExport}>
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4" />
        </svg>
      </Button>
    ),
    meta: <small id="result-meta" title={meta || undefined}>{meta}</small>,
    continueButton: (
      <IconButton id="continue-result" label="이 결과로 이어서 질문" hidden={continueHidden} onClick={() => {
        if (blocked(get()) || !(currentView() || validExportTab(activeResult()))) return;
        const current = activeResult();
        editor.conversation.follow({contextRequestId: current?.response?.inputType === 'natural' ? current.requestId || null : null, viewContext: currentView(), resultTabId: validExportTab(current) ? current!.id : null});
      }}>
        <Icon d="M4 5h16v11H9l-5 4zM12 8v5m-2.5-2.5h5" />
      </IconButton>
    ),
    refreshHidden: !(result && tab!.table),
    hint: <small id="result-edit-hint" className="result-edit-hint" hidden={!result} title={hint}>{hint}</small>,
    pager: (
      <div id="result-pager" className="result-pager" hidden={!pager}>
        <Button variant="quiet" id="page-prev" disabled={!offset || busyKey === 'page-prev'} onClick={() => pageResult(-1)}>{busyKey === 'page-prev' ? '처리 중…' : '‹ 이전 500행'}</Button>
        <small id="page-range" aria-live="polite">{pager ? (result.rowCount ? (offset + 1) + '–' + (offset + result.rowCount) + '행' : '더 이상 행이 없습니다') + (result.truncated ? ' · 다음 행 있음' : ' · 마지막') : ''}</small>
        <Button variant="quiet" id="page-next" disabled={!result?.truncated || busyKey === 'page-next'} onClick={() => pageResult(1)}>{busyKey === 'page-next' ? '처리 중…' : '다음 500행 ›'}</Button>
      </div>
    ),
  };
}

// WHERE condition on the tab's own SQL. What is typed stays with the tab until applied.
function ResultFilter() {
  useStore(state => state.resultTabs);
  const tab = useStore(state => activeResult(state));
  const isBlocked = useStore(blocked);
  const input = useRef<HTMLInputElement>(null);
  const shown = Boolean(tab?.status === 'success' && tab.response.result && sortable(tab) && !tab.response.explain);
  return (
    <form id="result-filter" className={'result-filter' + (tab?.filter ? ' active' : '')} hidden={!shown} onSubmit={event => {
      event.preventDefault();
      if (!tab) return;
      const text = input.current!.value.trim();
      if (!text && !tab.filter) { notice('필터 조건을 입력하세요.', true); return; }
      requery(tab, {sort: tab.sort as {column: number; desc: boolean} | null, filter: text || null}, text ? '필터를 적용하여 다시 조회하는 중…' : '필터를 지우고 다시 조회하는 중…');
    }}>
      <label htmlFor="result-filter-input">WHERE</label>
      {/* A new tab or filter starts from the tab's draft or applied condition. */}
      <input id="result-filter-input" key={(tab?.id || '') + ':' + (tab?.filter || '')} ref={input} type="text" autoComplete="off" spellCheck={false} maxLength={2000} disabled={isBlocked}
        defaultValue={tab?.filterDraft ?? tab?.filter ?? ''} onInput={event => { if (tab) tab.filterDraft = event.currentTarget.value; }}
        placeholder="예: amount > 1000" title="결과 필터 조건 (WHERE) · Enter로 적용 · 예: amount > 1000 AND customer LIKE '%김%'" />
      <IconButton id="result-filter-apply" className="result-filter-apply" type="submit" label="필터 적용" disabled={isBlocked}>
        <Icon d="m5 12 5 5 9-10" />
      </IconButton>
      <IconButton id="result-filter-clear" label="필터 지우기" disabled={isBlocked} onClick={() => {
        if (!tab) return;
        input.current!.value = '';
        tab.filterDraft = null;
        if (tab.filter) requery(tab, {sort: tab.sort as {column: number; desc: boolean} | null, filter: null}, '필터를 지우고 다시 조회하는 중…');
      }}>
        <Icon d="M7 7l10 10M17 7 7 17" />
      </IconButton>
    </form>
  );
}

function RequestFeedback() {
  useStore(state => state.resultTabs);
  const tab = useStore(state => activeResult(state));
  const response = tab?.status === 'success' ? tab.response : null;
  const label = !response ? '' : response.explain ? '실행 계획 (EXPLAIN · 조회는 실행하지 않음)' : response.export ? (response.export.migration ? '마이그레이션 SQL' : 'INSERT 추출')
    : response.inputType === 'sql' ? 'SQL 실행' : '자연어 → ' + (response.sql ? 'SQL' : '답변');
  const generated = !response ? '' : response.export ? response.export.tables.map((t: {sql: string}) => t.sql + ';').join('\n\n') : response.formattedSql || response.sql || '';
  return (
    <div id="request-feedback" hidden={!response}>
      <p id="answer-text">{label + (response?.message?.text ? ' · ' + response.message.text : '')}</p>
      {/* A new result starts folded. */}
      <details id="generated-details" key={tab?.id} hidden={!generated}>
        <summary>실행 SQL 확인</summary>
        <pre id="generated-sql">{generated}</pre>
        <Button variant="quiet" id="edit-generated" hidden={Boolean(response?.export)} onClick={() => loadEditor(generated)}>입력창으로 가져오기</Button>
      </details>
    </div>
  );
}

function RequestProgress() {
  const progress = useStore(state => state.progress);
  const [now, setNow] = useState(() => performance.now());
  const [ended, setEnded] = useState<number | null>(null);
  useEffect(() => {
    if (progress?.state !== 'pending') { setEnded(current => current ?? performance.now()); return; }
    setEnded(null);
    setNow(performance.now());
    const timer = setInterval(() => setNow(performance.now()), 1000);
    return () => clearInterval(timer);
  }, [progress?.state, progress?.start]);
  const seconds = progress ? Math.floor(((ended ?? now) - progress.start) / 1000) : 0;
  return (
    <div id="request-progress" className={'request-progress' + (progress?.leaving ? ' is-leaving' : '')} hidden={!progress} data-state={progress?.state}>
      <span className="request-progress-dot" aria-hidden="true"></span>
      <span id="request-progress-label" role="status">{progress?.label}</span>
      <small id="request-progress-time" aria-live="off">{progress ? Math.max(0, seconds) + '초 경과' : ''}</small>
    </div>
  );
}

function MainContext() {
  useStore(state => state.resultTabs);
  const tab = useStore(state => activeResult(state));
  const fresh = useStore(state => state.mainFresh);
  const isBlocked = useStore(blocked);
  useStore(state => state.detail);
  const view = currentView(), localExport = validExportTab(tab), useView = Boolean((view || localExport) && !fresh);
  return (
    <div className="main-context">
      <small id="main-context-label" title={localExport && useView ? '현재 INSERT 결과의 텍스트 표시만 로컬에서 처리할 수 있습니다.' : useView ? '현재 결과의 조회 SQL만 참조합니다. 결과 행과 이전 대화는 자동으로 보내지 않습니다.' : '선택한 DB의 스키마와 승인 지식은 계속 활용합니다.'}>
        {useView ? '현재 결과 기준 · ' + tab!.title : '새 질문 · 이전 대화와 결과 조건 없음'}
      </small>
      <Button variant="quiet" id="main-new-question" hidden={!useView} disabled={isBlocked} onClick={startFreshQuestion}>새 질문</Button>
      <Button variant="quiet" id="main-use-result" hidden={!(view || localExport) || useView} disabled={isBlocked} onClick={useCurrentResult}>현재 결과 참조</Button>
    </div>
  );
}

function ProviderOptions() {
  const catalog = useStore(state => state.providerCatalog);
  const off = useStore(noModel);
  return (
    <>
      {off && <option value="">모델 없음 · SQL만</option>}
      {catalog.map(p => <option key={p.id} value={p.id} disabled={!p.available}>{p.label + (p.available ? '' : ' · 미설치')}</option>)}
    </>
  );
}

// ⌘/Ctrl+Shift+F formats, Tab or → accepts the ghost SELECT, ⌘/Ctrl+Enter runs (with ⌥/Alt the whole tab), Tab indents.
// The completion popup handles its keys first and marks them handled.
function editorKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
  const native = event.nativeEvent, element = event.currentTarget;
  if (native.isComposing) return;
  if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === 'f') { event.preventDefault(); formatRequest(); return; }
  const ghost = element.dataset.ghost;
  if (!event.defaultPrevented && ghost && !element.value && ((event.key === 'Tab' && !event.shiftKey) || event.key === 'ArrowRight')) {
    event.preventDefault();
    element.value = ghost;
    element.setSelectionRange(ghost.length, ghost.length);
    element.dispatchEvent(new Event('input', {bubbles: true}));
    return;
  }
  if (!editor.completion.composing && native.keyCode !== 229 && !event.defaultPrevented && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    if (event.altKey) runScript(); else submitRequest();
    return;
  }
  if (!event.defaultPrevented && event.key === 'Tab' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault();
    document.execCommand('insertText', false, '  ');
  }
}

export function TabQuery() {
  useHostedModules();
  useLayout();
  const sideWidth = useSideWidth();
  const editorHeight = useEditorHeight();
  const side = useStore(state => state.sidePanel);
  const refreshing = useStore(state => state.busyKey === 'refresh-requests');
  const rail = (name: string) => ({
    'aria-pressed': side === name,
    className: side === name ? 'active' : undefined,
    onClick: () => { if (get().sidePanel === name) setSide(null); else editor.conversation.show(name); },
  });
  const tab = useStore(state => state.tab);
  const connection = useStore(state => state.detail?.connection);
  const schema = useStore(state => state.detail?.schema);
  const dialect = useStore(state => state.detail?.dialect as {blockingReason?: string; runtimeStatus?: string} | undefined);
  const scoped = useStore(hasScopes);
  const isBlocked = useStore(blocked);
  const busy = useStore(state => state.busy);
  const loading = useStore(state => state.loadingConnection);
  const busyKey = useStore(state => state.busyKey);
  const off = useStore(noModel);
  const provider = useStore(state => state.provider);
  const runInfo = useStore(state => state.editorRunInfo);
  const inputChoice = useStore(state => state.inputChoice);
  const fresh = useStore(state => state.mainFresh);
  const active = useStore(state => state.active);
  const current = useStore(state => activeResult(state));
  useStore(state => state.resultTabs);
  const header = useResultHeader();
  const view = currentView(), useView = Boolean((view || validExportTab(current)) && !fresh);
  // A browsed table's SELECT is offered as ghost text: typing covers it, Tab or → makes it real text.
  const ghost = current?.table && current.connectionId === active ? current.response?.sql || '' : '';
  const placeholder = ghost ? ghost + '   (Tab 또는 → 로 입력)' : off ? 'SQL을 입력하세요 · AI 모델이 연결되지 않아 자연어 요청은 처리할 수 없습니다'
    : useView ? '현재 결과에 대해 질문하거나 SQL을 입력하세요' : '새 질문이나 SQL을 입력하세요';
  const tables = (schema?.tables || []).filter(t => connection?.allowedSchemas.includes(t.schema));
  const completionStatus = (dialect?.blockingReason ? '자동완성 중지 · SQL 모드 호환 확인 필요 · '
    : engineName(connection?.engine || 'mariadb') + ' 문법 · ' + (dialect?.runtimeStatus === 'collected' ? '설정 확인됨' : '설정 미확인') + ' · ')
    + tables.length + '개 테이블 · Ctrl + Space로 추천' + (!schema?.collectedAt && scoped ? ' · 탐색기에서 테이블을 갱신하세요.' : '');
  const [cancelling, setCancelling] = useState(false);
  const label = (key: string, idle: string) => busyKey === key ? '처리 중…' : idle;
  return (
    <div id="tab-query" className="tab-panel" hidden={tab !== 'query'}>
      <div id="query-work-grid" className="work-grid">
        {" "}
        <div className="query-column">
          {" "}
          <section className="card result-card">
            <ResultTabs />
            <div id="result-panel" role="tabpanel" tabIndex={0} aria-busy={current?.status === 'loading'} aria-labelledby={current?.id}>
              <div className="card-heading result-toolbar">
                <div className={'result-title-row' + (header.exportResult ? '' : ' sr-only')}>
                  {header.title}
                  {header.exportButton}
                </div>
                <ResultFilter />
                {header.meta}
                <div className="result-actions" role="group" aria-label="결과 작업">
                  {header.count}
                  {header.continueButton}
                  <IconButton id="refresh-table" label="테이블 새로고침" title="현재 탭 테이블 새로고침" hidden={header.refreshHidden} onClick={refreshTable}>
                    <Icon d="M1 4v6h6M23 20v-6h-6M20.49 9A9 9 0 0 0 5.64 5.64L1 10m22 4-4.64 4.36A9 9 0 0 1 3.51 15" />
                  </IconButton>
                  {header.download}
                </div>
              </div>
              {header.hint}
              {/* Painted by paintResults(): the result grid owns this element's content. */}
              <div id="results" className="table-wrap"></div>
              {header.pager}
              <RequestFeedback />
            </div>
          </section>
          {" "}
          <div className="editor-bar">
            <div id="editor-splitter" className="editor-splitter" role="separator" aria-orientation="horizontal" aria-label="편집기 높이 조절" aria-valuemin={96} aria-valuemax={1200} tabIndex={0} title="드래그 또는 ↑ ↓ 키로 편집기 높이 조절 · 더블클릭: 편집기 줄이기 / 되돌리기" {...editorHeight.splitter}></div>
            <Button variant="quiet" className="editor-collapse" id="editor-collapse" title="편집기를 최소 높이로 줄여 결과를 크게 봅니다. 다시 누르면 되돌립니다." onClick={editorHeight.toggle}>{editorHeight.collapsed ? '편집기 펼치기' : '결과 크게'}</Button>
          </div>
          <div id="composer-home">
            <section id="query-composer" className="card request-card" aria-label="쿼리 입력">
              {" "}
              <RequestProgress />
              <MainContext />
              <form id="request-form" onSubmit={event => { event.preventDefault(); submitRequest(); }}>
                <label className="sr-only" htmlFor="request-input">SQL 또는 자연어 요청</label>
                {" "}
                <div className="composer-surface">
                  {" "}
                  <div id="worksheet-tabs" className="worksheet-tabs" role="tablist" aria-label="SQL 편집기 탭"></div>
                  <div className="editor-wrap">
                    <pre id="editor-highlight" className="editor-highlight" aria-hidden="true"></pre>
                    {/* The text belongs to the editor tabs (worksheets.js), so React never sets the value. */}
                    <textarea id="request-input" wrap="off" aria-autocomplete="list" aria-controls="sql-suggestions" aria-describedby="completion-status compose-shortcuts"
                      className={'sql-editor' + (ghost ? ' ghost-sql' : '')} data-ghost={ghost} rows={8} spellCheck={false} maxLength={200000} placeholder={placeholder} required disabled={isBlocked}
                      onInput={() => { editor.sheets?.changed(); set({inputChoice: false}); }} onKeyDown={editorKeyDown} />
                    <div id="sql-completion" className="sql-completion" hidden>
                      <div className="completion-heading">
                        {"SQL 자동완성 "}
                        <small>↑↓ 선택 · Tab / Enter 입력 · Esc 닫기</small>
                      </div>
                      <div id="sql-suggestions" role="listbox" aria-label="SQL 추천"></div>
                    </div>
                  </div>
                  {" "}
                  <div className="compose-footer">
                    <div className="compose-tools">
                      <label className="model-picker" htmlFor="provider">
                        <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5">
                          <path d="m12 3 2.5 6.5L21 12l-6.5 2.5L12 21l-2.5-6.5L3 12l6.5-2.5Z" />
                        </svg>
                        <select id="provider" aria-label="AI 제공자" value={provider} disabled={isBlocked} title={off ? NO_MODEL_HINT : ''} onChange={event => set({provider: event.target.value})}><ProviderOptions /></select>
                      </label>
                      <Button variant="quiet" className="sql-file-button" id="open-sql-file" title="SQL 파일을 새 편집기 탭으로 열기" aria-label="SQL 파일 열기" onClick={openSqlFile}>
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
                          <path d="M14 3v5h5M9 14l2 2-2 2m4 0h3" />
                        </svg>
                      </Button>
                      <Button variant="quiet" className="explain-button" id="explain-request" title="입력한 조회 SQL의 실행 계획 보기 (EXPLAIN · 조회는 실행하지 않음)" disabled={!connection || isBlocked || !scoped} onClick={explainRequest}>{label('explain-request', '실행 계획')}</Button>
                      <Button variant="quiet" className="explain-button" id="format-request" title="입력한 SQL 정렬 (⌘ / Ctrl + Shift + F) · 실행하지 않음" disabled={!connection || isBlocked} onClick={formatRequest}>정렬</Button>
                      <Button variant="quiet" className="sql-file-button" id="save-sql" title="이 탭의 내용을 .sql 파일로 저장" aria-label="이 탭의 내용을 .sql 파일로 저장" disabled={isBlocked} onClick={saveSql}>
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4" />
                        </svg>
                      </Button>
                      <input id="import-file-input" type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={event => importFileChosen(event.currentTarget)} />
                      <input id="sql-file-input" type="file" accept=".sql,text/plain,application/sql" hidden onChange={event => sqlFileChosen(event.currentTarget)} />
                      <Badge id="write-status">{connection ? connection.allowWrites ? '변경 허용 · 적용 전 확인' : '읽기 전용' : ''}</Badge>
                    </div>
                    <Button variant="quiet" className="cancel-query" id="cancel-query" title="실행 중인 DB 조회 취소" hidden={!busy || loading} disabled={cancelling}
                      onClick={async () => { setCancelling(true); try { await cancelQuery(); } finally { setCancelling(false); } }}>조회 취소</Button>
                    <Button variant="quiet" className="run-script" id="run-script" title="탭 전체를 스크립트로 실행 (⌥ / Alt + ⌘ / Ctrl + Enter)" onClick={runScript}>{label('run-script', '전체 실행')}</Button>
                    <Button variant="primary" id="run-request" type="submit" aria-label={busy ? '요청 처리 중' : '쿼리 실행'} aria-busy={busy} title="커서가 있는 문장 또는 선택한 부분 실행 (⌘ / Ctrl + Enter)" disabled={!connection || isBlocked || !scoped}>
                      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 19V5m-6 6 6-6 6 6" />
                      </svg>
                    </Button>
                  </div>
                  {" "}
                </div>
                {" "}
                <div className="compose-caption">
                  <small id="completion-status" className="completion-status">{completionStatus}</small>
                  <small id="editor-run-info" className="editor-run-info" aria-live="polite">
                    {runInfo?.text}
                    {runInfo?.action && <>{' '}<Button variant="quiet" className="editor-run-action" onClick={runInfo.action.run}>{runInfo.action.label}</Button></>}
                  </small>
                  <small id="compose-shortcuts">⌘ / Ctrl + Enter 문장 실행 · ⌥ / Alt + ⌘ / Ctrl + Enter 전체 실행 · ⌘ / Ctrl + Shift + F 정렬</small>
                </div>
                <small id="compose-model-note" className="compose-model-note" hidden={!off} title={NO_MODEL_HINT}>AI 모델 미연결 · SQL만 실행됩니다</small>
                <small className="compose-help">SELECT 최대 500행 · 질문·참조 문서와 중간 대상 확인용 식별 정보(최대 10행)는 선택한 AI로 전송됩니다.</small>
              </form>
              {" "}
              <div id="input-choice" className="input-choice" hidden={!inputChoice}>
                <p>입력 의도를 확인해 주세요.</p>
                <button id="choose-sql" disabled={isBlocked} onClick={() => submitRequest('sql')}>SQL로 실행</button>
                <button id="choose-natural" disabled={isBlocked} onClick={() => submitRequest('natural')}>자연어로 처리</button>
              </div>
              {" "}
            </section>
          </div>
          {" "}
        </div>
        {" "}
        <div id="side-resize" className="side-resize" role="separator" aria-orientation="vertical" aria-label="오른쪽 패널 너비 조절" aria-valuemin={260} aria-valuemax={900} tabIndex={0} title="드래그 또는 ← → 키로 오른쪽 패널 너비 조절" {...sideWidth}></div>
        <aside id="request-side-panel" className="card request-side-panel">
          <div className="side-tabs tab-list" role="tablist" aria-label="대화와 요청 히스토리">
            <button id="side-conversation-tab" role="tab" aria-controls="conversation-panel" aria-selected="false" tabIndex={-1}>대화</button>
            <button id="side-history-tab" role="tab" aria-controls="request-history-panel" aria-selected="true">히스토리</button>
          </div>
          <section id="conversation-panel" role="tabpanel" aria-labelledby="side-conversation-tab" hidden>
            <div className="conversation-toolbar">
              <small id="conversation-context"></small>
              <div>
                <Button variant="quiet" id="new-conversation" title="기록은 유지하고 아래에서 새 조회를 시작합니다.">새 조회</Button>
                <Button variant="quiet" id="undock-conversation" title="아래에서 새 조회 시작" aria-label="아래에서 새 조회 시작" hidden>↙</Button>
              </div>
            </div>
            <div id="conversation-messages" role="log" aria-label="AI 대화" aria-live="polite" aria-relevant="additions"></div>
          </section>
          <section id="request-history-panel" className="request-history-panel" role="tabpanel" aria-labelledby="side-history-tab">
            <div className="card-heading">
              <h2>요청 히스토리</h2>
              <Button variant="quiet" id="refresh-requests" disabled={refreshing} onClick={() => runBusy('refresh-requests', '히스토리를 가져오는 중…', async () => { await refreshDetail(); notice('히스토리를 갱신했습니다.'); })}>{refreshing ? '처리 중…' : '새로고침'}</Button>
            </div>
            <p className="panel-description">
              누르면 원문을 입력창에 불러옵니다.
              <br />
              실행 버튼을 눌러 조회하세요.
            </p>
            <RequestHistory />
          </section>
          <div id="side-composer" hidden>
            <form id="conversation-form" onSubmit={event => { event.preventDefault(); submitRequest('natural', true); }}>
              <label className="sr-only" htmlFor="conversation-input">현재 요청에 이어서 답변</label>
              <textarea id="conversation-input" rows={3} maxLength={10000} required placeholder={off ? 'AI 모델이 연결되지 않아 대화를 사용할 수 없습니다' : '현재 요청에 이어서 답변하세요'}
                onKeyDown={event => {
                  if (!event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229 && event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault();
                    submitRequest('natural', true);
                  }
                }} />
              <div className="compose-footer">
                <label className="model-picker side-model" title="대화에 사용할 AI (아래 입력창과 같은 설정)">
                  <select id="side-provider" aria-label="대화 AI 제공자" value={provider} onChange={event => set({provider: event.target.value})}><ProviderOptions /></select>
                </label>
                <small>⌘ / Ctrl + Enter 전송</small>
                <Button variant="primary" id="run-conversation" type="submit">{label('run-conversation', '보내기')}</Button>
              </div>
            </form>
          </div>
        </aside>
        <nav id="side-rail" className="side-rail" aria-label="오른쪽 패널">
          <button id="rail-toggle" className="panel-toggle" type="button" aria-pressed={Boolean(side)} title="오른쪽 패널 열기/닫기" aria-label="오른쪽 패널 열기/닫기"
            onClick={() => { if (get().sidePanel) setSide(null); else editor.conversation.show(get().lastSide); }}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
              <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
              <path d="M14.5 4.5v15" />
            </svg>
          </button>
          <button id="rail-conversation" type="button" title="대화" aria-label="대화 패널" {...rail('conversation')}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 5h16v11H9l-5 4z" />
            </svg>
            <span>대화</span>
          </button>
          <button id="rail-history" type="button" title="요청 히스토리" aria-label="요청 히스토리 패널" {...rail('history')}>
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="12" r="8" />
              <path d="M12 8v4l3 2" />
            </svg>
            <span>기록</span>
          </button>
        </nav>
        {" "}
      </div>
    </div>
  );
}
