export function StructureDialog() {
  return (
    <dialog id="structure-dialog" aria-labelledby="structure-title">
      <div className="dialog-heading">
        <div>
          <div className="eyebrow">TABLE STRUCTURE · 미리보기 후 실행</div>
          <h2 id="structure-title"></h2>
          <small className="muted">마지막으로 수집한 구조 기준입니다. 바꾼 항목만 SQL이 됩니다. 기본값은 SQL 식으로 입력합니다(문자열은 '값').</small>
        </div>
        <button data-close="structure-dialog" type="button" aria-label="닫기">✕</button>
      </div>
      <label className="structure-name">
        테이블 이름
        <input id="structure-name" autoComplete="off" spellCheck={false} />
      </label>
      <div className="table-wrap structure-wrap">
        <table id="structure-columns">
          <thead>
            <tr>
              <th>컬럼 이름</th>
              <th>타입</th>
              <th>NULL 허용</th>
              <th>기본값 (SQL 식)</th>
              <th>주석</th>
              <th>삭제</th>
            </tr>
          </thead>
          <tbody></tbody>
        </table>
      </div>
      <button id="structure-add-column" type="button" className="quiet">＋ 컬럼 추가</button>
      <h3 className="structure-heading">인덱스</h3>
      <div className="table-wrap structure-wrap">
        <table id="structure-indexes">
          <thead>
            <tr>
              <th>이름</th>
              <th>컬럼 (쉼표 구분)</th>
              <th>UNIQUE</th>
              <th>삭제</th>
            </tr>
          </thead>
          <tbody></tbody>
        </table>
      </div>
      <button id="structure-add-index" type="button" className="quiet">＋ 인덱스 추가</button>
      <h3 className="structure-heading">실행할 SQL</h3>
      <pre id="structure-sql" className="ddl-body"></pre>
      <p id="structure-error" className="error" role="alert"></p>
      <div className="dialog-actions">
        <button data-close="structure-dialog" type="button">취소</button>
        <button id="structure-preview" className="primary" type="button">구조 변경 미리보기</button>
      </div>
    </dialog>
  );
}
