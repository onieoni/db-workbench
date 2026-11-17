import {useEffect, useRef, useState} from 'react';
import {api} from '../../api';
import {refreshDetail, route} from '../../connections';
import {formatDate, get, notice, runBusy, set, useStore} from '../../store';
import {Button, EmptyState} from '../ui';

interface Note {id: string; title: string; body: string}
type SourceFile = string | {path: string};
interface Sources {files?: SourceFile[]; removed?: SourceFile[]; changed?: SourceFile[]; indexedAt?: string}

const EMPTY_NOTE = {id: '', title: '', body: ''};
const filePath = (f: SourceFile) => typeof f === 'string' ? f : f.path;

// 참조 & 개인 노트: shared schema documents (documents.js), the read-only reference folder and personal notes.
export function TabKnowledge() {
  const tab = useStore(state => state.tab);
  const active = useStore(state => state.active);
  const sourceRoot = useStore(state => state.detail?.connection.sourceRoot);
  const sources = useStore(state => state.detail?.sources as Sources | undefined) || {};
  const notes = useStore(state => state.detail?.notes as Note[] | undefined) || [];
  const busyKey = useStore(state => state.busyKey);
  const [note, setNote] = useState(EMPTY_NOTE);
  const title = useRef<HTMLInputElement>(null);
  // Each opened connection starts with an empty note form.
  useEffect(() => setNote(EMPTY_NOTE), [active]);
  const files = [...(sources.files || []).map(filePath), ...(sources.removed || []).map(f => '삭제됨 · ' + filePath(f))];
  const refreshSources = () => runBusy('refresh-sources', '참조 문서를 읽고 변경 사항을 확인하는 중…', async () => {
    const next = await api<Sources>(route('/sources'), {});
    set(state => ({detail: state.detail && {...state.detail, sources: next}}));
    notice('참조 문서를 갱신했습니다. 개인 노트는 보존됩니다.');
  });
  const save = () => runBusy('note-save', '개인 노트를 저장하는 중…', async () => {
    const saved = await api<Note>(route('/notes'), {title: note.title, body: note.body, ...(note.id ? {id: note.id} : {})});
    await refreshDetail();
    setNote({id: saved.id, title: saved.title, body: saved.body});
    notice('개인 노트를 저장했습니다.');
  });
  return (
    <div id="tab-knowledge" className="tab-panel" hidden={tab !== 'knowledge'}>
      <section className="card">
        <h2>공유 스키마 문서</h2>
        <p>Markdown을 선택하고 관련 테이블과 기존 지식을 확인한 뒤 사용합니다. 원본 파일은 변경하지 않습니다.</p>
        {/* Both filled and handled by documents.js. */}
        <Button variant="quiet" id="import-document">Markdown 가져오기</Button>
        <div id="documents-list"></div>
      </section>
      {" "}
      <div className="knowledge-grid">
        <section className="card">
          <div className="card-heading">
            <h2>읽기 전용 참조 원본</h2>
            <button id="refresh-sources" disabled={busyKey === 'refresh-sources'} onClick={refreshSources}>{busyKey === 'refresh-sources' ? '처리 중…' : '문서 갱신'}</button>
          </div>
          <p className="panel-description">연결 설정에서 원본 폴더와 하위 범위를 지정하세요. 원본 파일은 수정하지 않습니다.</p>
          <code id="source-root">{active ? sourceRoot || '참조 폴더가 설정되지 않았습니다.' : ''}</code>
          <p id="source-status" className="muted">{active ? (sources.files || []).length + '개 파일' + (sources.indexedAt ? ' · 수집 ' + formatDate(sources.indexedAt) : '')
            + ' · 변경 ' + (sources.changed || []).length + ' · 삭제 ' + (sources.removed || []).length : ''}</p>
          <div id="sources">
            {active && !files.length && <EmptyState>문서 경로를 설정한 후 문서를 갱신하세요.</EmptyState>}
            {files.map((path, i) => <div key={i} className="file-item">{path}</div>)}
          </div>
        </section>
        <section className="card">
          <div className="card-heading">
            <h2>개인 지식 노트</h2>
            <button id="new-note" onClick={() => { setNote(EMPTY_NOTE); title.current?.focus(); }}>새 노트</button>
          </div>
          <p className="panel-description">이 연결만의 Markdown 지식입니다. 원본 문서와 별도로 보관됩니다.</p>
          <div id="notes-list">
            {notes.map(n => <button key={n.id} onClick={() => setNote({id: n.id, title: n.title, body: n.body})}>{n.title}</button>)}
          </div>
          <form id="note-form" onSubmit={event => { event.preventDefault(); if (!get().busy) save(); }}>
            <input id="note-id" type="hidden" value={note.id} readOnly />
            <label htmlFor="note-title">제목</label>
            <input id="note-title" ref={title} required placeholder="예: 매출 집계 기준" value={note.title} onChange={event => { const value = event.target.value; setNote(n => ({...n, title: value})); }} />
            <label htmlFor="note-body">Markdown 내용</label>
            <textarea id="note-body" rows={12} required placeholder="확인한 업무 규칙과 해석을 기록하세요." value={note.body} onChange={event => { const value = event.target.value; setNote(n => ({...n, body: value})); }} />
            <Button variant="primary" type="submit">{busyKey === 'note-save' ? '처리 중…' : '노트 저장'}</Button>
          </form>
        </section>
      </div>
    </div>
  );
}
