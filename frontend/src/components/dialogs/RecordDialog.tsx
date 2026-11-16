export function RecordDialog() {
  return (
    <dialog id="record-dialog" aria-labelledby="record-title">
      <div className="dialog-heading">
        <div>
          <div className="eyebrow">RECORD · READ ONLY</div>
          <h2 id="record-title"></h2>
          <small id="record-meta" className="muted"></small>
        </div>
        <button data-close="record-dialog" type="button" aria-label="닫기">✕</button>
      </div>
      <div id="record-body" className="record-body" tabIndex={0}></div>
      <div className="dialog-actions">
        <button id="record-copy" type="button" className="quiet">이 레코드 복사 (TSV)</button>
        <button id="record-prev" type="button">‹ 이전 행</button>
        <button id="record-next" type="button">다음 행 ›</button>
      </div>
    </dialog>
  );
}
