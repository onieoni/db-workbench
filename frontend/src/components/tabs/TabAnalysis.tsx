import {useStore} from '../../store';

export function TabAnalysis() {
  const tab = useStore(state => state.tab);
  return (
    <div id="tab-analysis" className="tab-panel" hidden={tab !== 'analysis'}>
      <div className="analysis-layout">
        <section className="card analysis-card analysis-run" aria-label="분석 실행">
          <div className="card-heading">
            <div>
              <h2>스키마 자동 분석</h2>
              <small>구조를 읽어 테이블 설명과 관계 후보를 Markdown으로 정리합니다.</small>
            </div>
            <button id="start-analysis" className="primary">자동 분석</button>
          </div>
          {" "}
          <div id="analysis-scopes" className="analysis-scopes" aria-label="분석할 스키마"></div>
          {" "}
          <p className="panel-description">같은 컬럼명을 기본 연관 후보로 보고 타입 차이·공통 컬럼·여러 후보를 특이점으로 기록합니다. 실제 데이터 행은 AI에 보내지 않습니다. 재분석해도 개인 노트는 유지됩니다.</p>
          {" "}
          <div className="analysis-progress">
            <div className="analysis-progress-text">
              <span id="analysis-progress" role="status"></span>
              <small id="analysis-current" className="muted"></small>
              <progress id="analysis-bar" hidden></progress>
            </div>
            <button id="cancel-analysis" className="quiet" hidden>분석 중지</button>
          </div>
          {" "}
          <div id="analysis-documents"></div>
          {" "}
          <h3 className="analysis-runs-title">분석 이력</h3>
          <div id="analysis-runs" className="analysis-runs"></div>
        </section>
        <section className="card analysis-center" aria-label="정리 문서와 관계 다이어그램">
          <div className="analysis-views" role="tablist">
            <button type="button" role="tab" className="active" data-analysis-view="doc" aria-selected="true">정리 문서</button>
            <button type="button" role="tab" data-analysis-view="er" aria-selected="false">관계 다이어그램</button>
            <button id="export-schema-doc" type="button" className="quiet analysis-export">Markdown 내보내기</button>
          </div>
          <div id="analysis-doc-view" className="analysis-doc-view">
            <div id="analysis-viewer" className="analysis-viewer" hidden>
              <h3 id="analysis-document-title">분석 문서</h3>
              <div id="analysis-document-body" className="markdown-body"></div>
            </div>
            <p id="analysis-doc-empty" className="muted">왼쪽 분석 문서를 고르면 여기에서 읽습니다. 대화로 확인한 지식은 아래 DB 기억에서 승인해 문서에 더합니다.</p>
            <section className="analysis-memory">
              <h2>DB 기억</h2>
              <p className="panel-description">대화에서 확인한 지식은 직접 승인한 뒤 다음 조회에 사용됩니다.</p>
              <div id="memory-candidates"></div>
              <div id="memory-list"></div>
              <h2>개선 피드백</h2>
              <p className="panel-description">기억 제안·조회에서 발견한 문제와 기대 동작을 기록하고 처리 상태를 관리합니다.</p>
              <div id="memory-feedback-list"></div>
            </section>
          </div>
          <div id="analysis-er-view" className="analysis-er-view" hidden>
            <div className="analysis-er-toolbar">
              <label>
                {"스키마 "}
                <select id="analysis-er-scope"></select>
              </label>
              <small className="muted">탐색기에서 수집한 FK로 그립니다. 테이블 더블클릭: 속성 보기</small>
            </div>
            <div id="analysis-er" className="er-canvas analysis-er"></div>
          </div>
        </section>
        <section className="card analysis-chat" aria-label="분석 대화">
          <h2>분석 대화</h2>
          <p className="panel-description">테이블 의미·관계·업무 규칙을 묻거나 설명하세요. 데이터는 조회하지 않고, 필요하면 조회 허용을 먼저 묻습니다. 확인한 내용은 DB 기억 후보로 제안됩니다.</p>
          <form id="schema-question-form" className="schema-question-form">
            <textarea id="schema-question" rows={3} maxLength={10000} placeholder="예: orders.status 코드 값의 의미는? / order_lines는 orders와 어떤 관계야?" />
            <button id="schema-question-send" className="primary" type="submit">질문하기</button>
          </form>
          <section id="analysis-interview-section" className="interview-section" hidden>
            <div className="interview-heading">
              <h3>AI 확인 질문</h3>
              <small id="analysis-interview-count" className="muted"></small>
            </div>
            <p className="panel-description">테이블을 눌러 질문을 보세요. 중요하지 않으면 건너뛰고, 답변은 기억 카드에서 승인한 뒤 활용합니다.</p>
            <div id="analysis-interviews" className="interview-list"></div>
          </section>
          <h3>대화 목록</h3>
          <div id="schema-threads" className="schema-threads"></div>
          <div id="schema-thread" className="schema-thread"></div>
        </section>
      </div>
    </div>
  );
}
