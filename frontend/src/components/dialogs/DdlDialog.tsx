export function DdlDialog() {
  return (
    <dialog id="ddl-dialog" aria-labelledby="ddl-title">
      <div className="dialog-heading">
        <div>
          <div className="eyebrow">TABLE DDL · READ ONLY</div>
          <h2 id="ddl-title"></h2>
          <small id="ddl-meta" className="muted"></small>
        </div>
        <button data-close="ddl-dialog" type="button" aria-label="닫기">✕</button>
      </div>
      <pre id="ddl-body" className="ddl-body" tabIndex={0}></pre>
      <div className="dialog-actions">
        <button id="ddl-copy" className="primary" type="button">DDL 복사</button>
      </div>
    </dialog>
  );
}
