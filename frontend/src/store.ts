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
  [key: string]: unknown;
}

// Field names match the previous page's `state` object: the browser tests read them as `state.<name>`.
export interface AppState {
  connections: Connection[];
  providers: Record<string, unknown>;
  providerCatalog: ProviderInfo[];
  defaultSource: string;
  preferences: Preferences;
  active: string | null;
  detail: unknown;
  busy: boolean;
  loadingConnection: boolean;
  resultTabs: unknown[];
  // Screen state
  tab: Tab;
  notice: {text: string; error: boolean} | null;
  settingsOpen: boolean;
  explorerCollapsed: boolean;
  appVersion: string;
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
  tab: 'query',
  notice: null,
  settingsOpen: false,
  explorerCollapsed: false,
  appVersion: '',
}));

export const set = useStore.setState;
export const get = useStore.getState;

export function notice(text: string, error = false) {
  set({notice: text ? {text, error} : null});
}

type ServerState = Pick<AppState, 'connections' | 'providers' | 'providerCatalog' | 'defaultSource' | 'preferences'>;

export async function loadState() {
  const data = await api<ServerState>('/state');
  set({...data, preferences: data.preferences || {}, providerCatalog: data.providerCatalog || []});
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

// With no model installed the app runs in "SQL only" mode.
export const noModel = (state: AppState) => !state.providerCatalog.some(provider => provider.available);

// Screens without a model picker use the 설정 default; it falls back to the first installed model.
export function defaultProvider(state: AppState) {
  const available = state.providerCatalog.filter(provider => provider.available);
  return (available.find(provider => provider.id === state.preferences.defaultProvider) || available[0])?.id || '';
}

// The browser tests read the app state as `state.<name>`, as they did with the previous page.
Object.defineProperty(window, 'state', {get});
