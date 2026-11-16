export function CompareDialog() {
  return (
    <dialog id="compare-dialog" aria-labelledby="compare-title">
      <div className="dialog-heading">
        <div>
          <div className="eyebrow">SCHEMA COMPARE · READ ONLY</div>
          <h2 id="compare-title"></h2>
          <small className="muted">탐색기에서 마지막으로 수집한 구조끼리 비교합니다. DB를 조회하지 않습니다.</small>
        </div>
        <button data-close="compare-dialog" type="button" aria-label="닫기">✕</button>
      </div>
      <div className="compare-target">
        <label>
          비교 대상
          <select id="compare-target"></select>
        </label>
        <button id="compare-run" className="primary" type="button">비교</button>
      </div>
      <p id="compare-summary" role="status"></p>
      <div id="compare-result" className="compare-result" tabIndex={0}></div>
    </dialog>
  );
}
