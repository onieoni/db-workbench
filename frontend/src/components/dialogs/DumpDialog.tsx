export function DumpDialog() {
  return (
    <dialog id="dump-dialog" aria-labelledby="dump-title">
      <form id="dump-form" method="dialog">
        <div className="dialog-heading">
          <div>
            <div className="eyebrow">DUMP · 이 PC의 덤프 도구</div>
            <h2 id="dump-title">덤프 백업</h2>
          </div>
          <button type="button" data-close="dump-dialog" aria-label="닫기">✕</button>
        </div>
        <p id="dump-description" className="panel-description"></p>
        <label id="dump-file-row" hidden>
          복원할 덤프 파일
          <input id="dump-file" type="file" accept=".sql,.dump,application/sql,application/octet-stream" />
        </label>
        <label>
          DB 비밀번호
          <input id="dump-password" type="password" autoComplete="off" placeholder="비워두면 저장된 비밀번호 사용" />
        </label>
        <small className="muted">비밀번호는 이번 작업에만 쓰고 저장하지 않습니다. 명령줄에도 넣지 않습니다.</small>
        <p id="dump-error" className="error" role="alert"></p>
        <div className="dialog-actions">
          <button type="button" data-close="dump-dialog">취소</button>
          <button id="dump-run" className="primary" type="submit">백업 파일 만들기</button>
        </div>
      </form>
    </dialog>
  );
}
