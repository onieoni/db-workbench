export function ScopeDialog() {
  return (
    <dialog id="scope-dialog">
      <form id="scope-form">
        <div className="dialog-heading">
          <div>
            <div className="eyebrow">EXPLORER SCOPE</div>
            <h2 id="scope-title">DB 선택</h2>
          </div>
          <button type="button" data-close="scope-dialog" aria-label="닫기">✕</button>
        </div>
        <p className="panel-description">목록을 불러온 뒤 조회할 범위를 직접 선택하세요. 목록을 불러오는 것만으로 조회 권한이 추가되지는 않습니다.</p>
        <button id="discover-scopes" type="button">DB 목록 불러오기</button>
        <p id="scope-error" className="error" role="alert"></p>
        <div id="scope-options"></div>
        <div className="dialog-actions">
          <button type="button" data-close="scope-dialog">취소</button>
          <button id="apply-scopes" className="primary" type="submit">적용</button>
        </div>
      </form>
    </dialog>
  );
}
