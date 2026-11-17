import {useEffect, useState} from 'react';
import {openConnectionForm} from '../connections';
import {analysisOf, deferAnalysis, reviewAnalysis} from '../analysis';
import {blocked, engineName, NO_MODEL_HINT, noModel, useStore} from '../store';
import {TabAnalysis} from './tabs/TabAnalysis';
import {TabHistory} from './tabs/TabHistory';
import {TabKnowledge} from './tabs/TabKnowledge';
import {TabQuery} from './tabs/TabQuery';

// Status line under the header. Plain messages fade after a few seconds; errors stay.
function Notice() {
  const notice = useStore(state => state.notice);
  const [faded, setFaded] = useState(false);
  useEffect(() => {
    setFaded(false);
    if (!notice || notice.error) return;
    const timer = setTimeout(() => setFaded(true), 6000);
    return () => clearTimeout(timer);
  }, [notice]);
  return <div id="notice" role="status" hidden={!notice} className={[notice?.error ? 'error' : '', faded ? 'faded' : ''].join(' ').trim() || undefined}>{notice?.text}</div>;
}

// Asks once per connection to analyse its structure; ✕ defers it to the explorer's 자동 분석.
function AnalysisGuidance() {
  const analysis = useStore(state => analysisOf(state.detail));
  const isBlocked = useStore(blocked);
  const off = useStore(noModel);
  const deferring = useStore(state => state.busyKey === 'defer-analysis');
  const guidance = analysis.guidance;
  const text = !guidance?.needsScopes && analysis.scopes.some(s => s.needsQualityUpdate) ? '기존 문서의 관계·조회 범위·예외 항목을 보완하려면 재분석하세요. 기존 문서와 승인한 기억은 유지됩니다.'
    : guidance?.needsScopes ? '먼저 사용할 DB·스키마 범위를 선택하세요. 선택한 범위의 구조만 분석합니다.'
    : '선택한 AI로 테이블·컬럼·관계 후보를 분석하고, 업무 의미가 모호하면 질문을 정리합니다. 실제 데이터 행은 전송하지 않습니다. 아래에서 범위를 확인한 뒤 자동 분석을 시작하세요.';
  return (
    <section id="analysis-guidance" className="analysis-hint" aria-label="DB 구조 분석 안내" hidden={!guidance?.show}>
      <strong>이 DB의 구조를 함께 정리할까요?</strong>
      <small id="analysis-guidance-text">{text}</small>
      <button id="review-analysis" type="button" className="quiet" disabled={isBlocked || off} title={off ? NO_MODEL_HINT : ''} onClick={reviewAnalysis}>{guidance?.needsScopes ? 'DB·스키마 선택' : '분석 범위 선택'}</button>
      <button id="defer-analysis" className="quiet" type="button" title="나중에 (탐색기의 자동 분석에서 다시 시작)" aria-label="분석 안내 닫기" disabled={isBlocked} onClick={deferAnalysis}>{deferring ? '처리 중…' : '✕'}</button>
    </section>
  );
}

const ENVIRONMENTS: Record<string, string> = {development: '개발', staging: '스테이징', production: '운영'};

export function MainArea() {
  const hasConnections = useStore(state => state.connections.length > 0);
  const open = useStore(state => Boolean(state.active));
  const connection = useStore(state => state.detail?.connection);
  const isBlocked = useStore(blocked);
  const loading = useStore(state => state.loadingConnection);
  return (
    <main>
      <header>
        <div>
          <div className="eyebrow">DATABASE WORKSPACE</div>
          <h1 id="connection-title">{connection ? connection.name : '데이터와 대화를 시작하세요'}</h1>
          <div id="connection-meta" className="muted">
            {connection
              ? <><span className={'badge ' + connection.environment}>{ENVIRONMENTS[connection.environment] || connection.environment}</span>
                {'  ' + engineName(connection.engine) + '  ·  ' + connection.host + ':' + connection.port + ' / ' + (connection.database || '기본 DB 미지정')}</>
              : '회사와 프로젝트별로 연결을 관리합니다.'}
          </div>
        </div>
      </header>
      {" "}
      <Notice />
      <section id="welcome" className="welcome" hidden={open}>
        <div className="welcome-icon">▧</div>
        <div className="eyebrow">YOUR DATA, YOUR WORKSPACE</div>
        <div id="welcome-first" hidden={hasConnections}>
          <h2>
            흩어진 데이터에
            <br />
            하나의 작업 공간을.
          </h2>
          <p>
            MariaDB · PostgreSQL 연결을 추가하고
            <br />
            스키마와 문서를 바탕으로 질문해 보세요.
          </p>
          <button id="welcome-add" className="primary" disabled={isBlocked} onClick={() => openConnectionForm('new')}>첫 연결 추가하기 ＋</button>
        </div>
        <div id="welcome-pick" hidden={!hasConnections}>
          <h2>작업할 DB를 선택하세요.</h2>
          <p>
            왼쪽 탐색기에서 DB 연결을 펼치거나
            <br />
            연결 버튼을 누르면 작업 화면이 열립니다.
          </p>
        </div>
        <div className="welcome-features">
          <span>회사 · 프로젝트별 분리</span>
          <span>읽기 전용 기본값</span>
          <span>검토 후 변경 적용</span>
        </div>
      </section>
      {" "}
      <section id="workspace" hidden={!open} aria-busy={isBlocked} inert={loading}>
        <AnalysisGuidance />
        {" "}
        <TabQuery />
        {" "}
        <TabAnalysis />
        <TabKnowledge />
        <TabHistory />
      </section>
      {" "}
      <footer>
        {"DB WORKBENCH "}
        <span>작은 질문에서, 정확한 데이터로.</span>
      </footer>
    </main>
  );
}
