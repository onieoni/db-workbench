import {useStore} from '../../store';

export function TabQuery() {
  const tab = useStore(state => state.tab);
  return (
    <div id="tab-query" className="tab-panel" hidden={tab !== 'query'}>
      <div id="query-work-grid" className="work-grid">
        {" "}
        <div className="query-column">
          {" "}
          <section className="card result-card">
            <div id="result-tabs" role="tablist" aria-label="조회 결과 탭"></div>
            <div id="result-panel" role="tabpanel" tabIndex={0}>
              <div className="card-heading">
                <div>
                  <div className="result-title-row">
                    <h2 id="result-title">조회 결과</h2>
                    <button id="export-download" type="button" className="quiet export-download" title="INSERT .sql 저장" aria-label="INSERT .sql 저장" hidden>
                      <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4" />
                      </svg>
                    </button>
                    <select id="result-download" className="result-download" aria-label="결과 다운로드" title="현재 결과 탭의 행을 파일로 저장" hidden>
                      <option value="">다운로드…</option>
                      <optgroup label="불러온 행">
                        <option value="csv">CSV</option>
                        <option value="xlsx">Excel (XLSX)</option>
                        <option value="json">JSON</option>
                      </optgroup>
                      <optgroup id="download-all" label="전체 결과 (모든 행)">
                        <option value="all-csv">전체 CSV</option>
                        <option value="all-json">전체 JSON</option>
                      </optgroup>
                    </select>
                  </div>
                  <small id="result-meta"></small>
                  <button id="count-rows" className="quiet count-rows" type="button" title="필터를 포함한 전체 결과의 행 수 (COUNT)" hidden>전체 행 수</button>
                </div>
                <form id="result-filter" className="result-filter" hidden>
                  <label htmlFor="result-filter-input">WHERE</label>
                  <input id="result-filter-input" type="text" autoComplete="off" spellCheck={false} maxLength={2000} placeholder="결과 필터 조건 · 예: amount > 1000 AND customer LIKE '%김%' · Enter로 적용" />
                  <button id="result-filter-apply" className="quiet" type="submit">적용</button>
                  <button id="result-filter-clear" className="quiet" type="button">지우기</button>
                </form>
                <button id="continue-result" className="quiet" hidden>이 결과로 이어서 질문</button>
                <button id="refresh-table" type="button" className="quiet" title="현재 탭 테이블 새로고침" aria-label="테이블 새로고침" hidden>
                  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M1 4v6h6" />
                    <path d="M23 20v-6h-6" />
                    <path d="M20.49 9A9 9 0 0 0 5.64 5.64L1 10m22 4-4.64 4.36A9 9 0 0 1 3.51 15" />
                  </svg>
                </button>
              </div>
              <small id="result-edit-hint" className="result-edit-hint" hidden></small>
              <div id="results" className="table-wrap">
                <div className="empty">테이블을 선택하거나 SQL·자연어로 요청해 보세요.</div>
              </div>
              <div id="result-pager" className="result-pager" hidden>
                <button id="page-prev" className="quiet" type="button">‹ 이전 500행</button>
                <small id="page-range" aria-live="polite"></small>
                <button id="page-next" className="quiet" type="button">다음 500행 ›</button>
              </div>
              <div id="request-feedback" hidden>
                <p id="answer-text"></p>
                <details id="generated-details">
                  <summary>실행 SQL 확인</summary>
                  <pre id="generated-sql"></pre>
                  <button id="edit-generated" className="quiet">입력창으로 가져오기</button>
                </details>
              </div>
            </div>
          </section>
          {" "}
          <div className="editor-bar">
            <div id="editor-splitter" className="editor-splitter" role="separator" aria-orientation="horizontal" aria-label="편집기 높이 조절" aria-valuemin={96} aria-valuemax={1200} tabIndex={0} title="드래그 또는 ↑ ↓ 키로 편집기 높이 조절 · 더블클릭: 편집기 줄이기 / 되돌리기"></div>
            <button id="editor-collapse" type="button" className="quiet editor-collapse" title="편집기를 최소 높이로 줄여 결과를 크게 봅니다. 다시 누르면 되돌립니다.">결과 크게</button>
          </div>
          <div id="composer-home">
            <section id="query-composer" className="card request-card" aria-label="쿼리 입력">
              {" "}
              <div id="request-progress" className="request-progress" hidden>
                <span className="request-progress-dot" aria-hidden="true"></span>
                <span id="request-progress-label" role="status"></span>
                <small id="request-progress-time" aria-live="off"></small>
              </div>
              <div className="main-context">
                <small id="main-context-label"></small>
                <button id="main-new-question" type="button" className="quiet" hidden>새 질문</button>
                <button id="main-use-result" type="button" className="quiet" hidden>현재 결과 참조</button>
              </div>
              <form id="request-form">
                <label className="sr-only" htmlFor="request-input">SQL 또는 자연어 요청</label>
                {" "}
                <div className="composer-surface">
                  {" "}
                  <div id="worksheet-tabs" className="worksheet-tabs" role="tablist" aria-label="SQL 편집기 탭"></div>
                  <div className="editor-wrap">
                    <pre id="editor-highlight" className="editor-highlight" aria-hidden="true"></pre>
                    <textarea id="request-input" wrap="off" aria-autocomplete="list" aria-controls="sql-suggestions" aria-describedby="completion-status compose-shortcuts" className="sql-editor" rows={8} spellCheck={false} maxLength={200000} placeholder={"SQL이나 자연어 질문을 자유롭게 쓰세요. 문장은 ; 또는 빈 줄로 나뉩니다.\n⌘ / Ctrl + Enter: 커서가 있는 문장(또는 선택한 부분) 실행 · ⌥ / Alt + ⌘ / Ctrl + Enter: 탭 전체 실행"} required />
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
                        <select id="provider" aria-label="AI 제공자"></select>
                      </label>
                      <button id="open-sql-file" className="quiet sql-file-button" type="button" title="SQL 파일을 새 편집기 탭으로 열기" aria-label="SQL 파일 열기">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" />
                          <path d="M14 3v5h5M9 14l2 2-2 2m4 0h3" />
                        </svg>
                      </button>
                      <button id="explain-request" className="quiet explain-button" type="button" title="입력한 조회 SQL의 실행 계획 보기 (EXPLAIN · 조회는 실행하지 않음)">실행 계획</button>
                      <button id="format-request" className="quiet explain-button" type="button" title="입력한 SQL 정렬 (⌘ / Ctrl + Shift + F) · 실행하지 않음">정렬</button>
                      <button id="save-sql" className="quiet sql-file-button" type="button" title="이 탭의 내용을 .sql 파일로 저장" aria-label="이 탭의 내용을 .sql 파일로 저장">
                        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                          <path d="M12 3v12m-4-4 4 4 4-4M5 16v4h14v-4" />
                        </svg>
                      </button>
                      <input id="import-file-input" type="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden />
                      <input id="sql-file-input" type="file" accept=".sql,text/plain,application/sql" hidden />
                      <span id="write-status" className="badge"></span>
                    </div>
                    <button id="cancel-query" className="quiet cancel-query" type="button" title="실행 중인 DB 조회 취소" hidden>조회 취소</button>
                    <button id="run-script" className="quiet run-script" type="button" title="탭 전체를 스크립트로 실행 (⌥ / Alt + ⌘ / Ctrl + Enter)">전체 실행</button>
                    <button id="run-request" className="primary" type="submit" aria-label="커서가 있는 문장 실행" title="커서가 있는 문장 또는 선택한 부분 실행 (⌘ / Ctrl + Enter)">
                      <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 19V5m-6 6 6-6 6 6" />
                      </svg>
                    </button>
                  </div>
                  {" "}
                </div>
                {" "}
                <div className="compose-caption">
                  <small id="completion-status" className="completion-status"></small>
                  <small id="editor-run-info" className="editor-run-info" aria-live="polite"></small>
                  <small id="compose-shortcuts">⌘ / Ctrl + Enter 문장 실행 · ⌥ / Alt + ⌘ / Ctrl + Enter 전체 실행 · ⌘ / Ctrl + Shift + F 정렬</small>
                </div>
                <small id="compose-model-note" className="compose-model-note" hidden>AI 모델 미연결 · SQL만 실행됩니다</small>
                <small className="compose-help">SELECT 최대 500행 · 질문·참조 문서와 중간 대상 확인용 식별 정보(최대 10행)는 선택한 AI로 전송됩니다.</small>
              </form>
              {" "}
              <div id="input-choice" className="input-choice" hidden>
                <p>입력 의도를 확인해 주세요.</p>
                <button id="choose-sql">SQL로 실행</button>
                <button id="choose-natural">자연어로 처리</button>
              </div>
              {" "}
            </section>
          </div>
          {" "}
        </div>
        {" "}
        <div id="side-resize" className="side-resize" role="separator" aria-orientation="vertical" aria-label="오른쪽 패널 너비 조절" aria-valuemin={260} aria-valuemax={900} tabIndex={0} title="드래그 또는 ← → 키로 오른쪽 패널 너비 조절"></div>
        <aside id="request-side-panel" className="card request-side-panel">
          <div className="side-tabs" role="tablist" aria-label="대화와 요청 히스토리">
            <button id="side-conversation-tab" role="tab" aria-controls="conversation-panel" aria-selected="false" tabIndex={-1}>대화</button>
            <button id="side-history-tab" role="tab" aria-controls="request-history-panel" aria-selected="true">히스토리</button>
          </div>
          <section id="conversation-panel" role="tabpanel" aria-labelledby="side-conversation-tab" hidden>
            <div className="conversation-toolbar">
              <small id="conversation-context"></small>
              <div>
                <button id="new-conversation" className="quiet" title="기록은 유지하고 아래에서 새 조회를 시작합니다.">새 조회</button>
                <button id="undock-conversation" className="quiet" title="아래에서 새 조회 시작" aria-label="아래에서 새 조회 시작" hidden>↙</button>
              </div>
            </div>
            <div id="conversation-messages" role="log" aria-label="AI 대화" aria-live="polite" aria-relevant="additions"></div>
          </section>
          <section id="request-history-panel" className="request-history-panel" role="tabpanel" aria-labelledby="side-history-tab">
            <div className="card-heading">
              <h2>요청 히스토리</h2>
              <button id="refresh-requests" className="quiet">새로고침</button>
            </div>
            <p className="panel-description">
              누르면 원문을 입력창에 불러옵니다.
              <br />
              실행 버튼을 눌러 조회하세요.
            </p>
            <div id="request-history"></div>
          </section>
          <div id="side-composer" hidden>
            <form id="conversation-form">
              <label className="sr-only" htmlFor="conversation-input">현재 요청에 이어서 답변</label>
              <textarea id="conversation-input" rows={3} maxLength={10000} placeholder="현재 요청에 이어서 답변하세요" required />
              <div className="compose-footer">
                <label className="model-picker side-model" title="대화에 사용할 AI (아래 입력창과 같은 설정)">
                  <select id="side-provider" aria-label="대화 AI 제공자"></select>
                </label>
                <small>⌘ / Ctrl + Enter 전송</small>
                <button id="run-conversation" className="primary" type="submit">보내기</button>
              </div>
            </form>
          </div>
        </aside>
        <nav id="side-rail" className="side-rail" aria-label="오른쪽 패널">
          <button id="rail-toggle" className="panel-toggle" type="button" aria-pressed="false" title="오른쪽 패널 열기/닫기" aria-label="오른쪽 패널 열기/닫기">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
              <rect x="3.5" y="4.5" width="17" height="15" rx="3" />
              <path d="M14.5 4.5v15" />
            </svg>
          </button>
          <button id="rail-conversation" type="button" aria-pressed="false" title="대화" aria-label="대화 패널">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M4 5h16v11H9l-5 4z" />
            </svg>
            <span>대화</span>
          </button>
          <button id="rail-history" type="button" aria-pressed="false" title="요청 히스토리" aria-label="요청 히스토리 패널">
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
