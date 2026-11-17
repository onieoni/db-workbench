import {analysisOf} from '../analysis';
import {set, useStore, type Tab} from '../store';

// Left menu: the icon buttons switch the work screen; 설정 sits at the bottom.
export function AppRail() {
  const current = useStore(state => state.tab);
  const running = useStore(state => analysisOf(state.detail).job.state === 'running');
  const screen = (tab: Tab) => ({
    'data-tab': tab,
    // The analysis button marks a running analysis.
    className: [tab === current ? 'active' : '', tab === 'analysis' && running ? 'running' : ''].filter(Boolean).join(' ') || undefined,
    'aria-current': tab === current ? 'page' as const : undefined,
    onClick: () => set({tab}),
  });
  return (
    <nav id="app-rail" className="app-rail" aria-label="작업 화면">
      <button {...screen('query')} title="데이터 조회">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 9h18M9 9v11M15 9v11" />
        </svg>
        <span>데이터 조회</span>
      </button>
      <button {...screen('analysis')} title="스키마 분석">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="3" y="3" width="7" height="6" rx="1.5" />
          <rect x="14" y="15" width="7" height="6" rx="1.5" />
          <rect x="14" y="3" width="7" height="6" rx="1.5" />
          <path d="M10 6h4M17.5 9v6M6.5 9v6.5a1.5 1.5 0 0 0 1.5 1.5h6" />
        </svg>
        <span>스키마 분석</span>
      </button>
      <button {...screen('knowledge')} title={"참조 & 개인 노트"}>
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M4 5a2 2 0 0 1 2-2h12v16H6a2 2 0 0 0-2 2z" />
          <path d="M4 19V5M8 7h6" />
        </svg>
        <span>참조·노트</span>
      </button>
      <button {...screen('history')} title="감사 기록">
        <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
        <span>감사 기록</span>
      </button>
      <div className="app-rail-bottom">
        <button id="open-settings" className="app-rail-settings" type="button" title="설정" aria-label="설정" onClick={() => set({settingsOpen: true})}>
          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3" />
            <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
          </svg>
          <span>설정</span>
        </button>
      </div>
    </nav>
  );
}
