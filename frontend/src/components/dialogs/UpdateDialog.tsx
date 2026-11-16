export function UpdateDialog() {
  return (
    <dialog id="update-dialog" aria-labelledby="update-title">
      <div className="dialog-heading">
        <h2 id="update-title">앱 업데이트</h2>
        <button id="close-update-dialog" type="button" aria-label="닫기">✕</button>
      </div>
      <p id="update-status" role="status"></p>
      <div id="update-notes" className="update-notes" hidden></div>
      <p id="update-description" className="panel-description">업데이트 후 설정을 유지하며 자동으로 다시 실행합니다.</p>
      <p id="update-error" className="error" role="alert"></p>
      <div className="dialog-actions">
        <button id="recheck-updates" type="button">다시 확인</button>
        <button id="download-update" className="primary" type="button" disabled>업데이트</button>
      </div>
    </dialog>
  );
}
