import {flushSync} from 'react-dom';
import {api} from './api';
import {blocked, formatDate, get, hasScopes, loadState, notice, runBusy, set, without, type Connection, type Detail, type Schema, type Table} from './store';

const path = (id: string, suffix = '') => '/connections/' + encodeURIComponent(id) + suffix;
// Route of the query target (the previous page's route()).
export const route = (suffix = '') => path(get().active!, suffix);

// Check before the operation, so accepting a host never replays a query or a write.
export async function ensureSshHostKey(ssh: Connection['ssh']) {
  if (!ssh?.enabled) return;
  const address = {host: ssh.host || '', port: ssh.port ?? 22};
  const path = '/ssh/host-key';
  const key = await api<{known: true} | {known: false; algorithm: string; fingerprint: string; token: string}>(path, address);
  if (key.known) return;
  if (get().sshHostKey) throw new Error('다른 SSH 호스트 키를 확인하고 있습니다. 잠시 후 다시 연결하세요.');
  const trust = await new Promise<boolean>(decide => {
    set({sshHostKey: {...address, algorithm: key.algorithm, fingerprint: key.fingerprint, decide}});
  });
  if (!trust) throw new Error('SSH 호스트 키 등록을 취소했습니다.');
  const result = await api<{known: boolean}>(path, {...address, token: key.token});
  if (!result.known) throw new Error('SSH 호스트 키를 등록하지 못했습니다.');
}

// Each selection gets a number; an answer for an older selection is dropped.
let selectionVersion = 0;

// Screens prepare for a newly opened connection (each adds a listener); the query screen (query.ts) may stop a
// disconnect (unsaved cell edits).
export const screenHooks = {
  opened: [] as ((detail: Detail) => void)[],
  // The connection's settings changed (new revision): cell edits of its results are no longer valid.
  revised: () => {},
  mayClose: () => true,
  closed: () => {},
};

// The query target's detail also fills its explorer tree, which stays when another connection becomes the target.
function setDetail(detail: Detail) {
  const id = detail.connection.id;
  set(state => ({
    detail,
    explorerCache: {...state.explorerCache, [id]: {connection: detail.connection, schema: detail.schema || {}}},
    explorerLoads: without(state.explorerLoads, id),
    explorerErrors: without(state.explorerErrors, id),
    expanded: id + ':connection-root' in state.expanded ? state.expanded : {...state.expanded, [id + ':connection-root']: true},
  }));
}

export async function selectConnection(id: string, forSettings = false) {
  const version = ++selectionVersion;
  set({loadingConnection: true});
  try {
    notice('연결 정보를 불러오는 중…');
    const detail = await api<Detail>(path(id));
    if (version !== selectionVersion) return;
    // An unreachable SSH host must not prevent correcting its settings.
    const editingSsh = forSettings && detail.connection.ssh?.enabled;
    if (!editingSsh) await ensureSshHostKey(detail.connection.ssh);
    if (version !== selectionVersion) return;
    set({active: id});
    setDetail(detail);
    for (const opened of screenHooks.opened) opened(detail);
    notice('');
    if (!editingSsh && hasScopes(get()) && !detail.schema?.collectedAt) {
      notice('자동완성을 위해 테이블·컬럼 정보를 수집하는 중…');
      try {
        const schema = await api<Schema>(path(id, '/schema'), {});
        if (version !== selectionVersion) return;
        setDetail({...get().detail!, schema});
        await refreshDetail();
        if (version !== selectionVersion) return;
        notice('');
      } catch (error) {
        if (version === selectionVersion) notice('테이블 정보를 수집하지 못했습니다. 탐색기에서 갱신할 수 있습니다: ' + (error as Error).message, true);
      }
    }
  } catch (error) {
    if (version === selectionVersion) notice((error as Error).message, true);
  } finally {
    if (version === selectionVersion) set({loadingConnection: false});
  }
}

export async function refreshDetail() {
  const id = get().active, version = selectionVersion;
  if (!id) return;
  const detail = await api<Detail>(path(id));
  if (id !== get().active || version !== selectionVersion) return;
  const revised = get().detail?.connection.revision !== detail.connection.revision;
  setDetail(detail);
  if (revised) screenHooks.revised();
}

// Back to "no DB selected": the workspace closes; result tabs and saved passwords stay. Selecting again reopens it.
export function disconnectConnection() {
  const state = get();
  if (blocked(state) || !state.active || !screenHooks.mayClose()) return;
  selectionVersion++;
  screenHooks.closed();
  const name = state.detail?.connection.name || '';
  set({active: null, detail: null});
  notice(name + ' 연결을 해제했습니다. 저장한 비밀번호와 열린 결과 탭은 유지됩니다.');
}

// Explorer actions on a table switch to its connection first. True when it is the idle query target.
export async function useTableConnection(id: string) {
  if (blocked(get())) return false;
  if (get().active !== id) await selectConnection(id);
  return get().active === id && !blocked(get());
}

export type ConnectionAction = 'connect' | 'disconnect' | 'refresh' | 'settings' | 'duplicate';

export async function connectionAction(c: Connection, action: ConnectionAction) {
  if (blocked(get())) return;
  if (action === 'connect') {
    set(state => ({expanded: {...state.expanded, [c.id + ':connection-root']: true}}));
    return selectConnection(c.id);
  }
  if (action === 'disconnect') return disconnectConnection();
  if (action === 'refresh') {
    if (c.id === get().active) return refreshSchema();
    set(state => ({explorerCache: without(state.explorerCache, c.id), explorerLoads: without(state.explorerLoads, c.id)}));
    return loadExplorer(c.id);
  }
  if (action === 'settings') {
    if (c.id !== get().active) {
      await selectConnection(c.id, true);
      if (get().active !== c.id) return;
    }
    return openConnectionForm('edit');
  }
  if (action === 'duplicate') return openConnectionForm('duplicate', c);
}

let loadTicket = 0;

// Fills the explorer tree of a connection that is not the query target (no selection change).
export async function loadExplorer(id: string) {
  const state = get();
  if (blocked(state) || id in state.explorerLoads) return;
  const config = state.connections.find(c => c.id === id);
  if (!config) return;
  const ticket = ++loadTicket, revision = config.revision;
  set(s => ({explorerLoads: {...s.explorerLoads, [id]: ticket}, explorerErrors: without(s.explorerErrors, id)}));
  const current = () => get().explorerLoads[id] === ticket && get().connections.some(c => c.id === id && c.revision === revision);
  try {
    const detail = await api<Detail>(path(id));
    if (!current()) return;
    if (!detail.schema?.collectedAt && detail.connection.allowedSchemas.length) {
      await ensureSshHostKey(detail.connection.ssh);
      if (!current()) return;
      detail.schema = await api<Schema>(path(id, '/schema'), {});
      if (!current()) return;
    }
    set(s => ({explorerCache: {...s.explorerCache, [id]: {connection: detail.connection, schema: detail.schema || {}}}}));
  } catch (error) {
    if (current()) set(s => ({explorerErrors: {...s.explorerErrors, [id]: (error as Error).message}}));
  } finally {
    if (current()) set(s => ({explorerLoads: without(s.explorerLoads, id)}));
  }
}

export async function reorderConnections(ids: string[], focusId: string) {
  try {
    const result = await api<{connections: Connection[]}>('/connections/order', {ids});
    flushSync(() => set({connections: result.connections}));
    document.querySelector<HTMLElement>('#schema .connection-branch[data-connection="' + CSS.escape(focusId) + '"]>summary')?.focus();
  } catch (error) {
    notice((error as Error).message, true);
    await loadState();
  }
}

function ddlChangeText(changes: Schema['ddlChanges']) {
  if (!changes) return '';
  const parts = [changes.added?.length && '추가 ' + changes.added.length, changes.changed?.length && '구조 변경 ' + changes.changed.length,
    changes.removed?.length && '삭제 ' + changes.removed.length].filter(Boolean);
  return parts.length ? ' DDL: ' + parts.join(' · ') + '개 테이블' : '';
}

// ↻: collects the query target's schema and DDL from the DB again.
export function refreshSchema() {
  return runBusy('refresh-schema', '실제 DB 스키마와 DDL을 수집하는 중…', async () => {
    await ensureSshHostKey(get().detail?.connection.ssh);
    const schema = await api<Schema>(route('/schema'), {});
    setDetail({...get().detail!, schema});
    await refreshDetail();
    notice('스키마를 갱신했습니다.' + ddlChangeText(schema.ddlChanges));
  });
}

export function openConnectionForm(mode: 'new' | 'edit' | 'duplicate', source: Connection | null = null, k8s = false) {
  if (blocked(get())) return;
  set({connectionForm: {mode, source: mode === 'edit' ? get().detail!.connection : source, k8s, nonce: Date.now()}});
}

export async function revokeKnowledgeLookup() {
  try {
    await api(route('/knowledge-lookup-permission'), {always: false});
    await refreshDetail();
    notice('읽기 조회 자동 허용을 해제했습니다.');
  } catch (error) {
    notice((error as Error).message, true);
  }
}

// Opens the DB/schema picker and refreshes the server's list, so DBs created or granted since the last look show up.
export function openScopes() {
  const state = get();
  if (blocked(state) || !state.detail) return;
  set({scope: {selected: state.detail.connection.allowedSchemas, error: ''}});
  return discoverScopes();
}

export function discoverScopes() {
  return runBusy('discover-scopes', '조회 가능한 목록을 확인하는 중…', async () => {
    set(state => ({scope: state.scope && {...state.scope, error: ''}}));
    try {
      await ensureSshHostKey(get().detail?.connection.ssh);
      const catalog = await api<Detail['catalog']>(route('/discover-scopes'), {});
      set(state => ({detail: state.detail && {...state.detail, catalog}}));
      notice('목록을 불러왔습니다. 조회할 범위를 선택하고 적용하세요.');
    } catch (error) {
      set(state => ({scope: state.scope && {...state.scope, error: (error as Error).message}}));
      throw error;
    }
  });
}

export function applyScopes(schemas: string[]) {
  return runBusy('apply-scopes', '조회 범위를 저장하는 중…', async () => {
    set(state => ({scope: state.scope && {...state.scope, error: ''}}));
    try {
      await api(route('/select-scopes'), {schemas});
      const {active, detail} = get();
      // Newly added scopes start folded.
      const added = schemas.filter(scope => !detail!.connection.allowedSchemas.includes(scope));
      set(state => ({expanded: {...state.expanded, ...Object.fromEntries(added.flatMap(scope => [[active + ':scope:' + scope, false], [active + ':tables:' + scope, false]]))}}));
      set({scope: null});
      await loadState();
      await selectConnection(active!);
      if (!hasScopes(get()) || get().detail?.schema?.collectedAt) notice('조회 범위를 적용했습니다.');
    } catch (error) {
      set(state => ({scope: state.scope && {...state.scope, error: (error as Error).message}}));
      throw error;
    }
  });
}

export async function copyText(text: string, label: string) {
  try {
    await navigator.clipboard.writeText(text);
    notice(label + '을 복사했습니다: ' + text);
  } catch {
    notice(label + ': ' + text + ' (클립보드를 쓸 수 없어 직접 복사하세요)');
  }
}

// Read-only DDL from the stored snapshot; no DB query.
export async function showDdl(connectionId: string, table: Table) {
  try {
    const result = await api<{ddl: string; collectedAt: string; changed?: boolean; added?: boolean}>(path(connectionId, '/ddl'), {schema: table.schema, table: table.name});
    set({ddl: {
      title: table.schema + '.' + table.name,
      meta: '수집 ' + formatDate(result.collectedAt) + (result.changed ? ' · 지난 수집 이후 구조 변경' : result.added ? ' · 새로 추가된 테이블' : ''),
      body: result.ddl,
    }});
  } catch (error) {
    notice((error as Error).message, true);
  }
}
