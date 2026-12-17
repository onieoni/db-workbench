import {create} from 'zustand';
import {api} from './api';

export type ThemeChoice = 'system' | 'light' | 'dark';
export type Tab = 'query' | 'analysis' | 'knowledge' | 'history';

export interface Preferences {
  theme?: ThemeChoice;
  defaultProvider?: string;
  explorerCollapsed?: boolean;
  sidePanel?: string | null;
  sidebarWidth?: number;
  sidePanelWidth?: number;
  editorHeight?: number;
}

export interface ProviderInfo {
  id: string;
  label: string;
  available: boolean;
}

export interface Connection {
  id: string;
  name: string;
  engine: 'mariadb' | 'postgres';
  environment: string;
  company?: string;
  project?: string;
  host: string;
  port: number;
  database: string;
  user?: string;
  revision: number;
  allowedSchemas: string[];
  allowWrites?: boolean;
  savePassword?: boolean;
  tls?: string;
  caFile?: string;
  sourceRoot?: string;
  sourcePaths?: string[];
  ssh?: {enabled?: boolean; host?: string; port?: number; user?: string; keyFile?: string};
  k8s?: {enabled?: boolean; context?: string; namespace?: string};
}

export interface Column {
  name: string;
  type: string;
  nullable?: boolean;
}

export interface Table {
  schema: string;
  name: string;
  columns?: Column[];
  primaryKey?: string[];
}

export interface Schema {
  tables?: Table[];
  collectedAt?: string;
  ddlChanges?: {added?: string[]; changed?: string[]; removed?: string[]};
}

// GET /api/connections/<id>. Parts used by later screens stay untyped until those screens move.
export interface Detail {
  connection: Connection;
  schema: Schema;
  catalog?: {schemas?: string[]};
  knowledgeLookup?: {always?: boolean};
  [key: string]: unknown;
}

// A result tab. Tabs are mutable records shared with the result grid (it keeps its draft on `grid`); after changing
// one, call touchResults() so the screen updates.
export interface ResultTab {
  id: string;
  title: string;
  number: number;
  input: string;
  table: Table | null;
  status: 'loading' | 'success' | 'error';
  error?: string;
  connectionId: string;
  connectionRevision: number;
  connectionName: string;
  // Server response; typed when the screens that read it move.
  response?: any;
  sql?: string;
  requestId?: string;
  scriptLabel?: string;
  sort?: unknown;
  filter?: string | null;
  filterDraft?: string | null;
  totalRows?: string | number | null;
  editStale?: boolean;
  gridWidths?: number[];
  // The result grid's draft (result-grid.js Draft).
  grid?: {dirty(): boolean; discard(): void; rows(): number; value(r: number, c: number): string | null | undefined;
    edits: Map<string, unknown>; deleted: Set<number>; base: unknown[]; isAdded(r: number): boolean;
    changes(): unknown[]; rowOps(): {deletes: unknown[]; inserts: unknown[]}};
}

export interface MenuItem {
  label: string;
  run: () => void;
}

export interface ConnectionForm {
  mode: 'new' | 'edit' | 'duplicate';
  source: Connection | null;
  k8s: boolean;
  // A new number per opening, so the form starts from its initial values each time.
  nonce: number;
}

// Field names match the previous page's `state` object: the browser tests read them as `state.<name>`.
export interface AppState {
  connections: Connection[];
  providers: Record<string, unknown>;
  providerCatalog: ProviderInfo[];
  defaultSource: string;
  preferences: Preferences;
  active: string | null;
  detail: Detail | null;
  busy: boolean;
  loadingConnection: boolean;
  resultTabs: ResultTab[];
  activeResultId: string | null;
  resultCounter: number;
  // The table last browsed from the explorer (highlighted there).
  selectedTable: Table | null;
  // AI model for requests from the editor and the side conversation.
  provider: string;
  // A request that could be SQL or a question asks which one it is.
  inputChoice: boolean;
  // Below the editor: what ran last, with an optional follow-up action.
  editorRunInfo: {text: string; action?: {label: string; run: () => void}} | null;
  // The request status line above the editor.
  progress: {state: 'pending' | 'done' | 'error'; label: string; start: number; leaving: boolean} | null;
  // "새 질문": the next editor request ignores the current result.
  mainFresh: boolean;
  // Right-hand panel: open view ('conversation' / 'history') or closed; the rail toggle reopens the last one.
  sidePanel: string | null;
  lastSide: string;
  // Screen state
  tab: Tab;
  notice: {text: string; error: boolean} | null;
  settingsOpen: boolean;
  explorerCollapsed: boolean;
  appVersion: string;
  // The button whose action is running shows "처리 중…" (the previous page's busy()).
  busyKey: string | null;
  // Explorer: open branches per `<connection id>:<branch key>`, folded groups, per-connection trees of the
  // connections that are not the query target, and their load state.
  expanded: Record<string, boolean>;
  collapsedGroups: string[];
  explorerCache: Record<string, {connection: Connection; schema: Schema}>;
  explorerLoads: Record<string, number>;
  explorerErrors: Record<string, string>;
  schemaFilter: string;
  // While filtering, branches open by themselves; a click toggles them only until the filter changes.
  filterToggles: Record<string, boolean>;
  menu: {x: number; y: number; items: MenuItem[]} | null;
  connectionForm: ConnectionForm | null;
  sshHostKey: {host: string; port: number; algorithm: string; fingerprint: string; decide: (trust: boolean) => void} | null;
  // DB / 스키마 선택 window: the checked names, kept while the list is loaded again.
  scope: {selected: string[]; error: string} | null;
  ddl: {title: string; meta: string; body: string} | null;
  tableProperties: {connection: Connection; table: Table; schema: Schema} | null;
  // Record view: one row of a result tab as column/value pairs.
  record: {tab: ResultTab; r: number} | null;
  // The write preview window (server preview with its one-use approval token). `armed` is false while applying.
  preview: Preview | null;
  analysisView: AnalysisView;
  // Explorer schema tools: ER diagram window, schema compare, dump backup/restore, structure editor.
  er: {connection: Connection; schema: Schema; scope: string; focus: string | null} | null;
  compare: {connectionId: string; scope: string} | null;
  dump: {connectionId: string; scope: string; restore: boolean} | null;
  structure: {engine: string; table: Table; nonce: number} | null;
  // App update: the latest check, the update window and its progress text (null shows the check result).
  update: {release: {currentVersion?: string; latestVersion?: string; status: string; installable?: boolean; message?: string; notes?: string} | null;
    open: boolean; checking: boolean; updating: boolean; status: string | null; error: string};
}

// Screen state of the analysis tab: scopes to analyse, the open document or diagram, the open conversation thread and
// interview table.
export interface AnalysisView {
  scopes: string[];
  view: 'doc' | 'er';
  document: {title: string; body: string} | null;
  thread: string | null;
  openTable: string | null;
  showDone: boolean;
}

export const initialView = (detail: Detail | null): AnalysisView => ({
  scopes: detail?.connection.allowedSchemas || [], view: 'doc', document: null, thread: null, openTable: null, showDone: false,
});

// A cell edit being reviewed: from the result grid (`grid`), or a single cell with its before/after values.
export interface PreviewCell {
  grid?: boolean;
  connectionId: string;
  revision: number;
  resultId: string;
  sql?: string;
  column?: string;
  original?: string | null;
  value?: string | null;
}

export interface Preview {
  // Server response: token, sql, kind, rowCount, columns/rows of the targets, expiresAt, requiresConfirmName, …
  data: any;
  cell: PreviewCell | null;
  // An applied script runs its reads afterwards, labelled like the script.
  script: {reads: string[]; label: string} | null;
  notice: string;
  error: string;
  armed: boolean;
}

export const useStore = create<AppState>(() => ({
  connections: [],
  providers: {},
  providerCatalog: [],
  defaultSource: '',
  preferences: {},
  active: null,
  detail: null,
  busy: false,
  loadingConnection: false,
  resultTabs: [],
  activeResultId: null,
  resultCounter: 0,
  selectedTable: null,
  provider: '',
  inputChoice: false,
  editorRunInfo: null,
  progress: null,
  mainFresh: false,
  sidePanel: null,
  lastSide: 'history',
  tab: 'query',
  notice: null,
  settingsOpen: false,
  explorerCollapsed: false,
  appVersion: '',
  busyKey: null,
  expanded: {},
  collapsedGroups: [],
  explorerCache: {},
  explorerLoads: {},
  explorerErrors: {},
  schemaFilter: '',
  filterToggles: {},
  menu: null,
  connectionForm: null,
  sshHostKey: null,
  scope: null,
  ddl: null,
  tableProperties: null,
  record: null,
  preview: null,
  analysisView: initialView(null),
  er: null,
  compare: null,
  dump: null,
  structure: null,
  update: {release: null, open: false, checking: false, updating: false, status: null, error: ''},
}));

export const set = useStore.setState;
export const get = useStore.getState;

export function notice(text: string, error = false) {
  set({notice: text ? {text, error} : null});
}

export const blocked = (state: AppState) => state.busy || state.loadingConnection;

// The previous page's busy(): one action at a time; its button shows "처리 중…" and errors become notices.
export async function runBusy(key: string, message: string, action: () => Promise<unknown>) {
  if (blocked(get())) return;
  set({busy: true, busyKey: key});
  notice(message);
  try {
    await action();
  } catch (error) {
    notice((error as Error).message, true);
  } finally {
    set({busy: false, busyKey: null});
  }
}

const without = <T,>(record: Record<string, T>, key: string) => {
  const next = {...record};
  delete next[key];
  return next;
};
export {without};

type ServerState = Pick<AppState, 'connections' | 'providers' | 'providerCatalog' | 'defaultSource' | 'preferences'>;

export async function loadState() {
  const data = await api<ServerState>('/state');
  set(state => {
    // A cached explorer tree is dropped once its connection is edited or deleted.
    const current = (id: string) => data.connections.some(c => c.id === id && c.revision === state.explorerCache[id]?.connection.revision);
    const stale = Object.keys(state.explorerCache).filter(id => !current(id));
    const prune = <T,>(record: Record<string, T>) => stale.reduce(without, record);
    return {
      ...data,
      preferences: data.preferences || {},
      providerCatalog: data.providerCatalog || [],
      explorerCache: prune(state.explorerCache),
      explorerLoads: prune(state.explorerLoads),
      explorerErrors: prune(state.explorerErrors),
    };
  });
}

// Layout and appearance choices are kept in the app preferences (not browser storage).
export function savePreference(value: Preferences, failure: string) {
  set(state => ({preferences: {...state.preferences, ...value}}));
  api('/preferences', value).catch(error => notice(failure + ': ' + error.message, true));
}

// The explorer folds to a thin rail; ⌘/Ctrl+B and the two panel buttons toggle it.
export function setExplorerCollapsed(explorerCollapsed: boolean) {
  set({explorerCollapsed});
  savePreference({explorerCollapsed}, '화면 설정을 저장하지 못했습니다');
}

export const NO_MODEL_HINT = 'AI 모델이 연결되지 않았습니다. SQL은 그대로 실행되고, 자연어 요청·자동 분석·대화는 Codex CLI 또는 Claude Code CLI를 설치하고 로그인한 뒤 사용할 수 있습니다.';

// With no model installed the app runs in "SQL only" mode.
export const noModel = (state: AppState) => !state.providerCatalog.some(provider => provider.available);

// Screens without a model picker use the 설정 default; it falls back to the first installed model.
export function defaultProvider(state: AppState) {
  const available = state.providerCatalog.filter(provider => provider.available);
  return (available.find(provider => provider.id === state.preferences.defaultProvider) || available[0])?.id || '';
}

export const touchResults = () => set(state => ({resultTabs: [...state.resultTabs]}));
export const activeResult = (state: AppState = get()) => state.resultTabs.find(t => t.id === state.activeResultId);

export const hasScopes = (state: AppState) => Boolean(state.detail?.connection.allowedSchemas.length);

export const engineName = (engine: string) => engine === 'postgres' ? 'PostgreSQL' : 'MariaDB';

export function formatDate(value: string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? String(value) : date.toLocaleString('ko-KR');
}

// The browser tests read the app state as `state.<name>`, as they did with the previous page.
Object.defineProperty(window, 'state', {get});
