import {useStore} from '../../store';

export function TabKnowledge() {
  const tab = useStore(state => state.tab);
  return (
    <div id="tab-knowledge" className="tab-panel" hidden={tab !== 'knowledge'}>
      <section className="card">
        <h2>공유 스키마 문서</h2>
        <p>Markdown을 선택하고 관련 테이블과 기존 지식을 확인한 뒤 사용합니다. 원본 파일은 변경하지 않습니다.</p>
        <button id="import-document" className="quiet">Markdown 가져오기</button>
        <div id="documents-list"></div>
      </section>
      {" "}
      <div className="knowledge-grid">
        <section className="card">
          <div className="card-heading">
            <h2>읽기 전용 참조 원본</h2>
            <button id="refresh-sources">문서 갱신</button>
          </div>
          <p className="panel-description">연결 설정에서 원본 폴더와 하위 범위를 지정하세요. 원본 파일은 수정하지 않습니다.</p>
          <code id="source-root"></code>
          <p id="source-status" className="muted"></p>
          <div id="sources"></div>
        </section>
        <section className="card">
          <div className="card-heading">
            <h2>개인 지식 노트</h2>
            <button id="new-note">새 노트</button>
          </div>
          <p className="panel-description">이 연결만의 Markdown 지식입니다. 원본 문서와 별도로 보관됩니다.</p>
          <div id="notes-list"></div>
          <form id="note-form">
            <input id="note-id" type="hidden" />
            <label htmlFor="note-title">제목</label>
            <input id="note-title" required placeholder="예: 매출 집계 기준" />
            <label htmlFor="note-body">Markdown 내용</label>
            <textarea id="note-body" rows={12} required placeholder="확인한 업무 규칙과 해석을 기록하세요." />
            <button className="primary" type="submit">노트 저장</button>
          </form>
        </section>
      </div>
    </div>
  );
}
