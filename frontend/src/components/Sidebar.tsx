import {useEffect, useRef, useState} from 'react';
import {flushSync} from 'react-dom';
import {openConnectionForm, openScopes, refreshSchema} from '../connections';
import {blocked, formatDate, hasScopes, savePreference, set, setExplorerCollapsed, useStore} from '../store';
import {Explorer} from './Explorer';
import {checkUpdates} from '../updates';
import {Button} from './ui';

const MIN_WIDTH = 220;
const maxWidth = () => Math.max(MIN_WIDTH, Math.min(640, Math.floor(window.innerWidth * .5)));

// Explorer width: drag the bar on its right edge or use ← →; saved as a layout preference.
function useSidebarWidth() {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{x: number; width: number} | null>(null);
  const [width, setWidth] = useState<number>();
  const saved = useStore(state => state.preferences.sidebarWidth);
  const current = () => handle.current!.parentElement!.getBoundingClientRect().width;
  const apply = (value: number, save: boolean) => {
    const next = Math.round(Math.max(MIN_WIDTH, Math.min(maxWidth(), value)));
    document.documentElement.style.setProperty('--sidebar-width', next + 'px');
    setWidth(next);
    if (save) savePreference({sidebarWidth: next}, '탐색기 너비를 저장하지 못했습니다');
  };
  useEffect(() => {
    if (saved) apply(saved, false);
    else setWidth(Math.round(current()));
  }, [saved]);
  return {
    ref: handle,
    'aria-valuenow': width,
    onPointerDown: (event: React.PointerEvent) => {
      if (event.button !== 0) return;
      drag.current = {x: event.clientX, width: current()};
      handle.current!.setPointerCapture(event.pointerId);
      event.preventDefault();
    },
    onPointerMove: (event: React.PointerEvent) => { if (drag.current) apply(drag.current.width + event.clientX - drag.current.x, false); },
    onPointerUp: (event: React.PointerEvent) => {
      if (!drag.current) return;
      apply(drag.current.width + event.clientX - drag.current.x, true);
      drag.current = null;
    },
    onKeyDown: (event: React.KeyboardEvent) => {
      if (!['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      event.preventDefault();
      apply(current() + (event.key === 'ArrowRight' ? 16 : -16), true);
    },
  };
}

export function Sidebar() {
  const collapsed = useStore(state => state.explorerCollapsed);
  const hasConnections = useStore(state => state.connections.length > 0);
  const version = useStore(state => state.appVersion);
  const release = useStore(state => state.update.release);
  const updateBusy = useStore(state => state.update.checking || state.update.updating);
  const active = useStore(state => state.detail?.connection);
  const collectedAt = useStore(state => state.detail?.schema?.collectedAt);
  const isBlocked = useStore(blocked);
  const canRefresh = useStore(state => !blocked(state) && hasScopes(state));
  const refreshing = useStore(state => state.busyKey === 'refresh-schema');
  const filter = useStore(state => state.schemaFilter);
  const resize = useSidebarWidth();
  // Focus follows to the button that undoes the change.
  const toggle = (value: boolean, focus: string) => {
    flushSync(() => setExplorerCollapsed(value));
    document.getElementById(focus)?.focus();
  };
  return (
    <aside className="sidebar">
      <div className="brand-row">
        <a className="brand" href="/">
          {"▧ "}
          <span>
            DB Workbench
            <small>나만의 데이터 작업실</small>
          </span>
        </a>
        <button id="explorer-collapse" className="panel-toggle" type="button" title="탐색기 접기 (⌘ / Ctrl + B)" aria-label="탐색기 접기" aria-expanded={!collapsed} onClick={() => toggle(true, 'explorer-expand')}>
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
            <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
            <path d="M9.5 4.5v15" />
          </svg>
        </button>
      </div>
      <button id="explorer-expand" className="panel-toggle explorer-expand" type="button" title="탐색기 펼치기 (⌘ / Ctrl + B)" aria-label="탐색기 펼치기" aria-expanded={!collapsed} hidden={!collapsed} onClick={() => toggle(false, 'explorer-collapse')}>
        <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
          <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
          <path d="M9.5 4.5v15" />
        </svg>
      </button>
      <div className="sidebar-heading">
        <span>DB 연결 · 스키마 · 테이블</span>
        <button id="add-connection" className="icon-button" type="button" title="새 DB 연결 추가" aria-label="새 DB 연결 추가" disabled={isBlocked} onClick={() => openConnectionForm('new')}>
          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
            <path d="M12 5v14M5 12h14" />
          </svg>
        </button>
      </div>
      <p id="explorer-empty" className="panel-description" hidden={hasConnections}>위의 ＋ 버튼으로 DB 연결을 추가하세요.</p>
      <section id="table-sidebar" className="schema-panel" hidden={!hasConnections} inert={isBlocked}>
        <div className="explorer-tools">
          <input id="schema-filter" placeholder="테이블 검색…" aria-label="테이블 검색" value={filter} onChange={event => set({schemaFilter: event.target.value, filterToggles: {}})} />
          <Button variant="quiet" id="refresh-schema" title="테이블 목록 갱신" aria-label="테이블 목록 갱신" disabled={!canRefresh} onClick={refreshSchema}>{refreshing ? '처리 중…' : '↻'}</Button>
        </div>
        <small id="explorer-target" className="explorer-target">{active ? '조회 대상 · ' + active.name : '상단 목록에서 조회 대상을 선택하세요.'}</small>
        <div className="scope-toolbar">
          <Button variant="quiet" id="select-scopes" disabled={!active} onClick={openScopes}>{active?.engine === 'postgres' ? '스키마 선택' : 'DB 선택'}</Button>
          <Button variant="quiet" id="open-analysis" disabled={!active} onClick={() => {
            flushSync(() => set({tab: 'analysis'}));
            document.getElementById('start-analysis')?.focus();
          }}>자동 분석</Button>
        </div>
        <small id="schema-date" className="muted">{collectedAt ? '갱신 ' + formatDate(collectedAt) : ''}</small>
        <Explorer />
      </section>
      <div className="sidebar-footer">
        <span className="status-dot"></span>
        {" 로컬 작업 공간 "}
        <small>127.0.0.1 · 개인 전용</small>
        <div className="update-toolbar">
          <span id="app-version">{version}</span>
          <Button variant="quiet" id="check-updates" disabled={updateBusy} onClick={() => checkUpdates(true)}>업데이트 확인</Button>
        </div>
        <button id="update-notice" className="update-notice" type="button" hidden={release?.status !== 'available'} onClick={() => set(state => ({update: {...state.update, open: true}}))}>
          {release ? '↥ 새 버전 ' + (release.latestVersion || '') + ' 사용 가능' : <><span aria-hidden="true">↥</span>{" 새 버전이 있습니다"}</>}
        </button>
      </div>
      <div id="sidebar-resize" className="sidebar-resize" role="separator" aria-orientation="vertical" aria-label="탐색기 너비 조절" aria-valuemin={220} aria-valuemax={640} tabIndex={0} title="드래그 또는 ← → 키로 너비 조절" {...resize}></div>
    </aside>
  );
}
