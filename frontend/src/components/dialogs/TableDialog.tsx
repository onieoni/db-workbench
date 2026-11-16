export function TableDialog() {
  return (
    <dialog id="table-dialog" aria-labelledby="table-dialog-title">
      <div className="dialog-heading">
        <div>
          <div className="eyebrow">TABLE PROPERTIES · READ ONLY</div>
          <h2 id="table-dialog-title"></h2>
          <small id="table-dialog-meta" className="muted"></small>
        </div>
        <button data-close="table-dialog" type="button" aria-label="닫기">✕</button>
      </div>
      <div id="table-dialog-tabs" className="table-dialog-tabs" role="tablist" aria-label="테이블 속성"></div>
      <div id="table-dialog-panel" className="table-dialog-panel" role="tabpanel" tabIndex={0}></div>
      <div className="dialog-actions">
        <button id="table-dialog-ddl" type="button">DDL 보기</button>
      </div>
    </dialog>
  );
}
