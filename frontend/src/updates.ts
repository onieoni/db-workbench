import {blocked, get, notice, set} from './store';

// App updates. The installed macOS app owns download, validation, replacement and restart; this page checks for a
// release, shows its notes and asks the app to update. The native side calls window.DBWorkbenchUpdateEvent (progress)
// and window.DBWorkbenchBeforeUpdate (may it go ahead?), and receives {action: 'requestUpdate'} through the
// dbWorkbenchUpdate message handler (tools/macos/NativeUpdates.swift). These names must not change.

export interface Release {
  currentVersion?: string;
  latestVersion?: string;
  status: string;
  installable?: boolean;
  message?: string;
  notes?: string;
}

declare global {
  interface Window {
    webkit?: {messageHandlers?: {dbWorkbenchUpdate?: {postMessage(message: unknown): void}}};
    DBWorkbenchUpdateEvent: (value: {phase?: string; message?: string}) => void;
    DBWorkbenchBeforeUpdate: () => boolean;
    DBWorkbenchUpdateReset: () => void;
  }
}

export const native = () => window.webkit?.messageHandlers?.dbWorkbenchUpdate;

const update = (changes: Partial<ReturnType<typeof get>['update']>) => set(state => ({update: {...state.update, ...changes}}));

export const canUpdate = () => {
  const {release} = get().update;
  return Boolean(native() && release?.installable && release.status === 'available');
};

function render(release: Release) {
  set(state => ({appVersion: release.currentVersion ? 'v' + release.currentVersion : '', update: {...state.update, release, status: null}}));
}

export async function checkUpdates(manual = false) {
  const state = get().update;
  if (state.checking || state.updating) return;
  update({checking: true, ...(manual ? {error: '', status: '새 버전을 확인하는 중…', open: true} : {})});
  try {
    const response = await fetch('/api/updates/check', {method: 'POST', headers: {'X-DB-Workbench': '1', 'Content-Type': 'application/json'}, body: JSON.stringify({force: manual})});
    if (!response.ok) throw Error();
    render(await response.json());
  } catch {
    render({currentVersion: get().update.release?.currentVersion, status: 'unavailable', message: '업데이트를 확인할 수 없습니다. 잠시 후 다시 확인하세요.'});
  } finally {
    update({checking: false});
  }
}

const PHASES: Record<string, string> = {
  cancelling: '업데이트 도우미를 취소하고 정리하는 중…',
  downloading: '새 버전을 다운로드하고 검증하는 중…',
  preparing: '앱 교체를 준비하는 중…',
  restarting: '진행 중인 요청을 마무리한 뒤 자동으로 다시 실행합니다.',
  cancelled: '업데이트를 취소했습니다. 기존 앱을 계속 사용할 수 있습니다.',
};

window.DBWorkbenchUpdateEvent = value => {
  if (!value || typeof value.phase !== 'string') return;
  if (value.phase === 'failed' || value.phase === 'cancelled') {
    update({updating: false});
    window.DBWorkbenchUpdateReset();
    if (value.phase === 'failed') update({error: value.message || '업데이트에 실패했습니다. 기존 앱은 유지됩니다.'});
  }
  if (PHASES[value.phase]) update({status: PHASES[value.phase]});
};

export function requestUpdate() {
  const {updating, checking, release} = get().update;
  if (updating || checking || !canUpdate() || !window.DBWorkbenchBeforeUpdate()) return;
  update({updating: true, error: '', status: '업데이트를 준비하는 중…'});
  try {
    native()!.postMessage({action: 'requestUpdate', version: release!.latestVersion});
  } catch {
    window.DBWorkbenchUpdateEvent({phase: 'failed', message: '네이티브 업데이트를 시작하지 못했습니다.'});
  }
}

// Updating drops unsaved result edits: ask once for the current set of drafts (the native side may ask again).
let approvedDraft: string | null = null;
window.DBWorkbenchUpdateReset = () => { approvedDraft = null; };
window.DBWorkbenchBeforeUpdate = () => {
  if (blocked(get())) { notice('진행 중인 작업을 마친 뒤 업데이트하세요.', true); return false; }
  document.getElementById('results')?.gridFinish?.();
  const drafts = get().resultTabs.filter(t => t.grid?.dirty()).map(t => [t.id, [...t.grid!.edits], [...t.grid!.deleted], (t.grid as unknown as {added: unknown}).added]);
  const signature = JSON.stringify(drafts);
  if (signature !== '[]' && signature !== approvedDraft && !window.confirm('업데이트하면 저장하지 않은 결과 편집이 사라집니다. 계속할까요?')) return false;
  approvedDraft = signature;
  return true;
};

// At startup, then every four hours while the window is visible.
export function startUpdateChecks() {
  checkUpdates();
  setInterval(() => { if (!document.hidden && !get().update.updating) checkUpdates(); }, 4 * 60 * 60 * 1000);
}
