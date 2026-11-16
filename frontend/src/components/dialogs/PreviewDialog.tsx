export function PreviewDialog() {
  return (
    <dialog id="preview-dialog">
      <div className="dialog-heading">
        <div>
          <div className="eyebrow">REVIEW BEFORE APPLY</div>
          <h2>데이터 변경 미리보기</h2>
        </div>
        <button data-close="preview-dialog" aria-label="닫기">✕</button>
      </div>
      <p id="preview-context"></p>
      <pre id="preview-sql"></pre>
      <section id="cell-preview-change" hidden>
        <strong id="cell-preview-column"></strong>
        <div className="cell-change-grid">
          <div>
            <small>기존 값</small>
            <pre id="cell-before"></pre>
          </div>
          <div>
            <small>변경할 값</small>
            <pre id="cell-after"></pre>
          </div>
        </div>
      </section>
      <p id="preview-notice"></p>
      <div id="preview-rows" className="table-wrap"></div>
      <p id="preview-expiry" className="muted"></p>
      <div id="preview-confirm-name-row" className="preview-confirm-name" hidden>
        <label id="preview-confirm-name-label" htmlFor="preview-confirm-name"></label>
        <input id="preview-confirm-name" autoComplete="off" spellCheck={false} />
      </div>
      <p id="preview-error" className="error" role="alert"></p>
      <div className="dialog-actions">
        <button data-close="preview-dialog">취소</button>
        <button id="confirm-write" className="danger-solid" title="⌘ / Ctrl + Enter">위 변경을 확인하고 적용</button>
      </div>
    </dialog>
  );
}
