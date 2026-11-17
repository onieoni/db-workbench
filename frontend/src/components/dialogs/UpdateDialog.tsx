import {canUpdate, checkUpdates, native, requestUpdate} from '../../updates';
import {set, useStore} from '../../store';
import {useDialog} from '../../useDialog';
import {Markdown} from '../Markdown';
import {Button, IconButton} from '../ui';

const LABELS = (release: {currentVersion?: string; latestVersion?: string; message?: string}): Record<string, string> => ({
  available: '새 버전 v' + release.latestVersion + '을 사용할 수 있습니다.',
  current: '현재 버전은 v' + release.currentVersion + '입니다. 더 최신인 정식 배포가 없습니다.',
  unchecked: '업데이트를 확인해 주세요.',
  unavailable: release.message || '업데이트 확인에 실패했습니다. DB 작업은 계속 사용할 수 있습니다.',
});

// The latest release, its notes and the update button (installed macOS app only).
export function UpdateDialog() {
  const update = useStore(state => state.update);
  const ref = useDialog(update.open);
  const release = update.release;
  const status = update.status ?? (release ? LABELS(release)[release.status] || LABELS(release).unavailable : '');
  const busy = update.updating || update.checking;
  return (
    <dialog id="update-dialog" aria-labelledby="update-title" ref={ref} onClose={() => set(state => ({update: {...state.update, open: false}}))}>
      <div className="dialog-heading">
        <h2 id="update-title">앱 업데이트</h2>
        <IconButton label="닫기" id="close-update-dialog" onClick={() => ref.current?.close()}>✕</IconButton>
      </div>
      <p id="update-status" role="status">{status}</p>
      <div id="update-notes" className="update-notes" hidden={!release?.notes}>{release?.notes && <Markdown text={release.notes} />}</div>
      <p id="update-description" className="panel-description">
        {!release ? '업데이트 후 설정을 유지하며 자동으로 다시 실행합니다.' : native()
          ? '업데이트 파일을 검증한 뒤 앱이 종료되고 자동으로 다시 실행됩니다. 연결 설정과 개인 데이터는 유지됩니다. 메모리에만 보관한 비밀번호는 다시 입력해야 합니다.'
          : '자동 업데이트는 설치된 macOS 앱에서 사용할 수 있습니다. 소스 실행 환경에서는 지원하지 않습니다.'}
      </p>
      <p id="update-error" className="error" role="alert">{update.error}</p>
      <div className="dialog-actions">
        <button id="recheck-updates" type="button" disabled={busy} onClick={() => checkUpdates(true)}>다시 확인</button>
        <Button variant="primary" id="download-update" disabled={busy || !canUpdate()} onClick={requestUpdate}>업데이트</Button>
      </div>
    </dialog>
  );
}
