import {Fragment, useEffect, useRef, useState, type ReactNode} from 'react';
// @ts-ignore TS7016 -- shared with the current page as a plain script (plan step 9 moves it)
import erDiagram from '../../../../dbworkbench/static/er-diagram.js';
import {analysisOf, askSchemaQuestion, cancelAnalysis, exportSchemaDocument, openAnalysisDocument, openInterview, openSchemaThread, pollAnalysis,
  setView, skipInterview, startAnalysis, type Analysis, type Interview} from '../../analysis';
import {parseMarkdown, type Block} from '../../knowledge';
import {blocked, formatDate, hasScopes, NO_MODEL_HINT, noModel, set, useStore, type Table} from '../../store';

const ErDiagram = erDiagram as {
  layout(tables: Table[], options: {hops: number}): {tooMany?: number; limit?: number; nodes: unknown[]};
  mount(container: HTMLElement, model: unknown, handlers: {onOpen?: (key: string) => void}): void;
};

// Markdown subset as React text (never HTML).
function Parts({parts}: {parts: {text: string; bold?: boolean; code?: boolean; href?: string}[]}) {
  return <>{parts.map((p, i) => p.bold ? <strong key={i}>{p.text}</strong> : p.code ? <code key={i}>{p.text}</code>
    : p.href ? <span key={i} className="note-link" title={p.href}>{p.text}</span> : <Fragment key={i}>{p.text}</Fragment>)}</>;
}

export function Markdown({text}: {text: string}) {
  return <>{parseMarkdown(text).map((block: Block, i) => {
    if (block.type === 'heading') return block.level <= 1 ? <h3 key={i}><Parts parts={block.content} /></h3> : <h4 key={i}><Parts parts={block.content} /></h4>;
    if (block.type === 'p' || block.type === 'quote') {
      return block.type === 'p' ? <p key={i}><Parts parts={block.content} /></p> : <blockquote key={i}><Parts parts={block.content} /></blockquote>;
    }
    if (block.type === 'pre') return <pre key={i}>{block.text}</pre>;
    if (!('items' in block)) return null;
    const List = block.type;
    return <List key={i}>{block.items.map((item, j) => <li key={j}><Parts parts={item} /></li>)}</List>;
  })}</>;
}

const STATES: Record<string, string> = {success: '완료', error: '실패', cancelled: '중단', running: '진행 중'};

function elapsed(startedAt?: string) {
  const seconds = startedAt ? Math.max(0, Math.round((Date.now() - Date.parse(startedAt)) / 1000)) : 0;
  return seconds >= 60 ? Math.floor(seconds / 60) + '분 ' + seconds % 60 + '초' : seconds + '초';
}

function progressText(job: Analysis['job'], pollError: string) {
  if (pollError) return '진행 상태를 확인하지 못했습니다: ' + pollError;
  if (job.state === 'running') return job.cancel ? '중지하는 중…' : job.phase + (job.total ? ' · ' + job.done + ' / ' + job.total + ' 테이블' : '') + ' · ' + elapsed(job.startedAt) + ' 경과';
  return job.state === 'error' ? job.error || '' : job.state === 'cancelled' ? '분석을 중지했습니다. 기존 문서는 유지됩니다.'
    : job.state === 'success' ? '분석 문서를 생성했습니다.' : '분석할 스키마를 선택하세요.';
}

// While a run is going, its status is asked every 2 seconds (5 after a failed check).
function usePolling(running: boolean, analysis: Analysis) {
  const active = useStore(state => state.active);
  const [pollError, setPollError] = useState('');
  useEffect(() => {
    if (!running || !active) { setPollError(''); return; }
    let timer: ReturnType<typeof setTimeout>, stopped = false;
    const tick = async () => {
      try { await pollAnalysis(active); setPollError(''); } catch (error) {
        if (!stopped) { setPollError((error as Error).message); timer = setTimeout(tick, 5000); }
      }
    };
    timer = setTimeout(tick, 2000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [running, active, analysis]);
  return pollError;
}

// AI interview questions: one folded row per table (opening one closes the others), finished tables behind
// 완료 n개 보기, so the conversation below stays in reach however many questions there are.
function Interviews({interviews}: {interviews: Interview[]}) {
  const {openTable, showDone} = useStore(state => state.analysisView);
  const isBlocked = useStore(blocked);
  const busyKey = useStore(state => state.busyKey);
  const pending = (q: Interview) => !q.answered && !q.skipped;
  const groups = new Map<string, Interview[]>();
  for (const q of interviews) {
    const key = q.scope + '.' + q.table;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(q);
  }
  const ordered = [...groups].sort((a, b) => (Number(b[1].some(pending)) - Number(a[1].some(pending))) || a[0].localeCompare(b[0]));
  const open = ordered.filter(([, items]) => items.some(pending)), finished = ordered.length - open.length;
  const multiSchema = new Set(interviews.map(q => q.scope)).size > 1;
  const action = (label: string, key: string, run: () => void) => (
    <button type="button" className="quiet" disabled={isBlocked} onClick={run}>{busyKey === key ? '처리 중…' : label}</button>
  );
  return (
    <div id="analysis-interviews" className="interview-list">
      {(showDone ? ordered : open).map(([name, items]) => {
        const left = items.filter(pending), done = items.filter(q => !pending(q)), isOpen = openTable === name;
        return (
          <details key={name} className="interview-group" open={isOpen}>
            <summary title={name} onClick={event => { event.preventDefault(); setView({openTable: isOpen ? null : name}); }}>
              <strong>{multiSchema ? name : items[0].table}</strong>
              <span className={'interview-badge' + (left.length ? '' : ' done')}>{left.length ? left.length + ' / ' + items.length : '완료'}</span>
            </summary>
            {isOpen && left.map(q => (
              <div key={q.id} className="interview-item">
                <p>{q.question}</p>
                <div className="interview-actions">
                  {action('답하기', 'interview:' + q.id, () => openInterview(q, 'interview:' + q.id))}
                  {action('건너뛰기', 'skip:' + q.id, () => skipInterview(q, true, 'skip:' + q.id))}
                </div>
              </div>
            ))}
            {isOpen && done.map(q => (
              <div key={q.id} className="interview-done">
                <div>
                  <small className="muted">{q.skipped ? '건너뜀' : '답변함 · 기억 승인 전'}</small>
                  <p>{q.question}</p>
                  {q.answered && !q.skipped && <p className="interview-answer">{'답: ' + q.answers[q.answers.length - 1]}</p>}
                </div>
                {q.skipped ? action('다시 표시', 'skip:' + q.id, () => skipInterview(q, false, 'skip:' + q.id))
                  : action('이어가기', 'interview:' + q.id, () => openInterview(q, 'interview:' + q.id))}
              </div>
            ))}
          </details>
        );
      })}
      {!open.length && !showDone && <p className="muted interview-empty">남은 질문이 없습니다.</p>}
      {finished > 0 && (
        <button type="button" className="quiet interview-more" onClick={() => setView({showDone: !showDone})}>
          {showDone ? '완료한 테이블 숨기기' : '완료한 테이블 ' + finished + '개 보기'}
        </button>
      )}
    </div>
  );
}

interface Message {role: string; kind?: string; text: string; at: string; requestId: string; conversationId?: string}

function SchemaThreads() {
  const messages = useStore(state => state.detail?.messages as Message[] | undefined) || [];
  const current = useStore(state => state.analysisView.thread);
  const roots = messages.filter(m => m.role === 'assistant' && (m.kind === 'schema_chat' || m.kind === 'schema_interview')).reverse().slice(0, 30);
  return (
    <div id="schema-threads" className="schema-threads">
      {!roots.length && <div className="empty">아직 대화가 없습니다. 위에서 질문해 보세요.</div>}
      {roots.map(m => {
        const first = messages.find(x => x.role === 'user' && x.conversationId === m.conversationId)?.text;
        const title = m.kind === 'schema_interview' ? m.text.split('\n')[0].replace('스키마 업무 확인 · ', '') + ' · ' + (m.text.split('\n')[1] || '확인 질문') : first || '새 스키마 대화';
        return (
          <button key={m.requestId} type="button" className={'schema-thread-item' + (m.requestId === current ? ' active' : '')} onClick={() => openSchemaThread(m.requestId)}>
            <strong>{title}</strong>
            <small>{formatDate(m.at) + (m.kind === 'schema_interview' ? ' · AI 확인 질문' : ' · 스키마 대화')}</small>
          </button>
        );
      })}
    </div>
  );
}

// Relationship diagram of one scope from the collected FKs (er-diagram.js draws it).
function AnalysisEr({shown}: {shown: boolean}) {
  const connection = useStore(state => state.detail?.connection);
  const schema = useStore(state => state.detail?.schema);
  const scopes = connection?.allowedSchemas || [];
  const [scope, setScope] = useState('');
  const current = scopes.includes(scope) ? scope : scopes[0] || '';
  const canvas = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!shown || !connection) return;
    const element = canvas.current!, tables = schema?.tables || [];
    const empty = (text: string) => { const div = document.createElement('div'); div.className = 'empty'; div.textContent = text; element.replaceChildren(div); };
    const model = ErDiagram.layout(tables.filter(t => t.schema === current), {hops: 1});
    if (model.tooMany) return empty('테이블이 ' + model.tooMany + '개라 한 화면에 그리지 않습니다(최대 ' + model.limit + '개). 탐색기에서 테이블 우클릭 → 주변 보기를 사용하세요.');
    if (!model.nodes.length) return empty('표시할 테이블이 없습니다. 탐색기 ↻로 구조를 수집하세요.');
    const byKey = new Map(tables.map(t => [t.schema + '.' + t.name, t]));
    ErDiagram.mount(element, model, {onOpen: key => { const table = byKey.get(key); if (table) set({tableProperties: {connection, table, schema: schema!}}); }});
  }, [shown, connection, schema, current]);
  return (
    <div id="analysis-er-view" className="analysis-er-view" hidden={!shown}>
      <div className="analysis-er-toolbar">
        <label>
          {"스키마 "}
          <select id="analysis-er-scope" value={current} onChange={event => setScope(event.target.value)}>{scopes.map(s => <option key={s} value={s}>{s}</option>)}</select>
        </label>
        <small className="muted">탐색기에서 수집한 FK로 그립니다. 테이블 더블클릭: 속성 보기</small>
      </div>
      {/* Drawn by er-diagram.js. */}
      <div id="analysis-er" className="er-canvas analysis-er" ref={canvas}></div>
    </div>
  );
}

export function TabAnalysis() {
  const tab = useStore(state => state.tab);
  const analysis = useStore(state => analysisOf(state.detail));
  const allowed = useStore(state => state.detail?.connection.allowedSchemas) || [];
  const view = useStore(state => state.analysisView);
  const isBlocked = useStore(blocked);
  const scoped = useStore(hasScopes);
  const off = useStore(noModel);
  const busyKey = useStore(state => state.busyKey);
  const running = analysis.job.state === 'running';
  const pollError = usePolling(running, analysis);
  const interviews = analysis.interviews || [];
  const remaining = interviews.filter(q => !q.answered && !q.skipped).length;
  const openTables = new Set(interviews.filter(q => !q.answered && !q.skipped).map(q => q.scope + '.' + q.table)).size;
  const question = useRef<HTMLTextAreaElement>(null);
  const label = (key: string, idle: string) => busyKey === key ? '처리 중…' : idle;
  const scopeBox = (name: string): ReactNode => (
    <label key={name} className="check">
      <input type="checkbox" value={name} checked={view.scopes.includes(name)}
        onChange={event => setView({scopes: event.target.checked ? [...view.scopes, name] : view.scopes.filter(s => s !== name)})} />
      {name}
    </label>
  );
  const sendQuestion = () => askSchemaQuestion(question.current!.value.trim(), () => { question.current!.value = ''; });
  return (
    <div id="tab-analysis" className="tab-panel" hidden={tab !== 'analysis'}>
      <div className="analysis-layout">
        <section className="card analysis-card analysis-run" aria-label="분석 실행">
          <div className="card-heading">
            <div>
              <h2>스키마 자동 분석</h2>
              <small>구조를 읽어 테이블 설명과 관계 후보를 Markdown으로 정리합니다.</small>
            </div>
            <button id="start-analysis" className="primary" disabled={!scoped || running || isBlocked || off} title={off ? NO_MODEL_HINT : ''} onClick={startAnalysis}>{label('start-analysis', '자동 분석')}</button>
          </div>
          {" "}
          <div id="analysis-scopes" className="analysis-scopes" aria-label="분석할 스키마" inert={running}>{allowed.map(scopeBox)}</div>
          {" "}
          <p className="panel-description">같은 컬럼명을 기본 연관 후보로 보고 타입 차이·공통 컬럼·여러 후보를 특이점으로 기록합니다. 실제 데이터 행은 AI에 보내지 않습니다. 재분석해도 개인 노트는 유지됩니다.</p>
          {" "}
          <div className="analysis-progress">
            <div className="analysis-progress-text">
              <span id="analysis-progress" role="status">{progressText(analysis.job, pollError)}</span>
              <small id="analysis-current" className="muted">{running && analysis.job.current?.length ? '분석 중: ' + analysis.job.current.join(', ') : ''}</small>
              <progress id="analysis-bar" hidden={!running} max={analysis.job.total || undefined} value={analysis.job.total ? analysis.job.done : undefined}></progress>
            </div>
            <button id="cancel-analysis" className="quiet" hidden={!running} disabled={Boolean(analysis.job.cancel)} onClick={cancelAnalysis}>{label('cancel-analysis', '분석 중지')}</button>
          </div>
          {" "}
          <div id="analysis-documents">
            {!analysis.scopes.length && <div className="empty">아직 분석 문서가 없습니다.</div>}
            {analysis.scopes.map(scope => (
              <div key={scope.name} className="analysis-scope">
                <strong>{scope.name}</strong>
                <small className={scope.stale ? 'error' : undefined}>
                  {formatDate(scope.at) + ' · ' + scope.provider + (scope.stale ? ' · 구조 변경됨: 재분석 필요' : scope.needsQualityUpdate ? ' · 관계·범위·예외 보완 권장' : '')}
                </small>
                {scope.files.map(file => (
                  <button key={file.id} className="quiet" onClick={() => openAnalysisDocument(file, 'document:' + file.id)}>{label('document:' + file.id, file.title)}</button>
                ))}
              </div>
            ))}
          </div>
          {" "}
          <h3 className="analysis-runs-title">분석 이력</h3>
          <div id="analysis-runs" className="analysis-runs">
            {!(analysis.runs || []).length && <div className="empty">아직 분석한 기록이 없습니다.</div>}
            {(analysis.runs || []).map((run, i) => (
              <div key={i} className={'analysis-run-item' + (run.state === 'error' ? ' error' : '')} title={run.error}>
                <strong>{formatDate(run.at)}</strong>
                <small>{(STATES[run.state] || run.state) + ' · ' + run.scopes.join(', ') + ' · ' + run.provider + (run.tables ? ' · ' + run.tables + '개 테이블' : '')}</small>
              </div>
            ))}
          </div>
        </section>
        <section className="card analysis-center" aria-label="정리 문서와 관계 다이어그램">
          <div className="analysis-views" role="tablist">
            {(['doc', 'er'] as const).map(name => (
              <button key={name} type="button" role="tab" className={view.view === name ? 'active' : undefined} data-analysis-view={name} aria-selected={view.view === name}
                onClick={() => setView({view: name})}>{name === 'doc' ? '정리 문서' : '관계 다이어그램'}</button>
            ))}
            <button id="export-schema-doc" type="button" className="quiet analysis-export" onClick={exportSchemaDocument}>{label('export-schema-doc', 'Markdown 내보내기')}</button>
          </div>
          <div id="analysis-doc-view" className="analysis-doc-view" hidden={view.view !== 'doc'}>
            <div id="analysis-viewer" className="analysis-viewer" hidden={!view.document}>
              <h3 id="analysis-document-title">{view.document?.title || '분석 문서'}</h3>
              <div id="analysis-document-body" className="markdown-body">{view.document && <Markdown text={view.document.body} />}</div>
            </div>
            <p id="analysis-doc-empty" className="muted" hidden={Boolean(view.document)}>왼쪽 분석 문서를 고르면 여기에서 읽습니다. 대화로 확인한 지식은 아래 DB 기억에서 승인해 문서에 더합니다.</p>
            {/* Filled by memory.js. */}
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
          <AnalysisEr shown={view.view === 'er'} />
        </section>
        <section className="card analysis-chat" aria-label="분석 대화">
          <h2>분석 대화</h2>
          <p className="panel-description">테이블 의미·관계·업무 규칙을 묻거나 설명하세요. 데이터는 조회하지 않고, 필요하면 조회 허용을 먼저 묻습니다. 확인한 내용은 DB 기억 후보로 제안됩니다.</p>
          <form id="schema-question-form" className="schema-question-form" onSubmit={event => { event.preventDefault(); sendQuestion(); }}>
            <textarea id="schema-question" ref={question} rows={3} maxLength={10000} placeholder="예: orders.status 코드 값의 의미는? / order_lines는 orders와 어떤 관계야?"
              onKeyDown={event => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.nativeEvent.isComposing) { event.preventDefault(); sendQuestion(); } }} />
            <button id="schema-question-send" className="primary" type="submit">{label('schema-question-send', '질문하기')}</button>
          </form>
          <section id="analysis-interview-section" className="interview-section" hidden={!interviews.length}>
            <div className="interview-heading">
              <h3>AI 확인 질문</h3>
              <small id="analysis-interview-count" className="muted">{remaining ? '남은 ' + remaining + ' · 테이블 ' + openTables + '개' : '모두 확인함'}</small>
            </div>
            <p className="panel-description">테이블을 눌러 질문을 보세요. 중요하지 않으면 건너뛰고, 답변은 기억 카드에서 승인한 뒤 활용합니다.</p>
            <Interviews interviews={interviews} />
          </section>
          <h3>대화 목록</h3>
          <SchemaThreads />
          {/* The open thread's element (knowledge.ts). */}
          <div id="schema-thread" className="schema-thread"></div>
        </section>
      </div>
    </div>
  );
}
