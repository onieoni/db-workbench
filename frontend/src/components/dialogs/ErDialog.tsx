export function ErDialog() {
  return (
    <dialog id="er-dialog" aria-labelledby="er-title">
      <div className="dialog-heading">
        <div>
          <div className="eyebrow">ER DIAGRAM · READ ONLY</div>
          <h2 id="er-title"></h2>
          <small id="er-meta" className="muted"></small>
        </div>
        <button data-close="er-dialog" type="button" aria-label="닫기">✕</button>
      </div>
      <div className="er-toolbar" role="toolbar" aria-label="ER 다이어그램 도구">
        <label className="er-scope">
          {"범위 "}
          <select id="er-hops">
            <option value="1">주변 1단계</option>
            <option value="2">주변 2단계</option>
            <option value="0">스키마 전체</option>
          </select>
        </label>
        <button id="er-zoom-in" type="button" className="quiet" aria-label="확대">＋</button>
        <button id="er-zoom-out" type="button" className="quiet" aria-label="축소">－</button>
        <button id="er-fit" type="button" className="quiet">맞춤</button>
        <button id="er-save" type="button" className="quiet">SVG 저장</button>
        <small className="muted">드래그로 이동 · 휠로 확대 · 테이블 클릭 강조 · 더블클릭/Enter 속성 보기</small>
      </div>
      <div id="er-canvas" className="er-canvas"></div>
    </dialog>
  );
}
