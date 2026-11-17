import {useEffect, useRef, useState} from 'react';
import {get, set, useStore} from '../../store';
import {runDump} from '../../tools';
import {useDialog} from '../../useDialog';
import {Button, IconButton, Field} from '../ui';

// Dump backup or restore of one scope with this PC's dump tools; the password is used for this job only.
export function DumpDialog() {
  const dump = useStore(state => state.dump);
  const postgres = useStore(state => state.detail?.connection.engine === 'postgres');
  const ref = useDialog(dump !== null);
  const file = useRef<HTMLInputElement>(null), password = useRef<HTMLInputElement>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!dump) return;
    file.current!.value = '';
    password.current!.value = '';
    setError('');
  }, [dump]);
  const scope = dump?.scope || '', restore = Boolean(dump?.restore);
  const description = !dump ? '' : restore
    ? postgres ? 'pg_restore로 이 앱에서 만든 .dump 파일을 ' + scope + ' 스키마에 복원합니다. 다음 단계에서 내용을 확인한 뒤 적용합니다.'
      : 'mariadb 클라이언트로 SQL 덤프를 ' + scope + ' DB에 실행합니다. 다음 단계에서 내용을 확인한 뒤 적용합니다.'
    : postgres ? 'pg_dump(사용자 지정 형식)로 ' + scope + ' 스키마 전체를 .dump 파일로 저장합니다.'
      : 'mariadb-dump(mysqldump)로 ' + scope + ' DB 전체를 .sql 파일로 저장합니다. 트리거는 포함하지 않습니다.';
  const close = () => ref.current?.close();
  return (
    <dialog id="dump-dialog" aria-labelledby="dump-title" ref={ref} onClose={() => set({dump: null})}>
      <form id="dump-form" method="dialog" onSubmit={event => {
        event.preventDefault();
        const job = dump, chosen = file.current!.files?.[0], secret = password.current!.value;
        if (!job || get().active !== job.connectionId) { setError('연결이 바뀌었습니다. 다시 선택하세요.'); return; }
        if (job.restore && !chosen) { setError('복원할 덤프 파일을 선택하세요.'); return; }
        password.current!.value = '';
        close();
        runDump(job, secret, chosen);
      }}>
        <div className="dialog-heading">
          <div>
            <div className="eyebrow">DUMP · 이 PC의 덤프 도구</div>
            <h2 id="dump-title">{dump ? (restore ? '덤프로 복원 · ' : '덤프 백업 · ') + scope : '덤프 백업'}</h2>
          </div>
          <IconButton label="닫기" data-close="dump-dialog" onClick={close}>✕</IconButton>
        </div>
        <p id="dump-description" className="panel-description">{description}</p>
        <label id="dump-file-row" hidden={!restore}>
          복원할 덤프 파일
          <input id="dump-file" ref={file} type="file" accept=".sql,.dump,application/sql,application/octet-stream" />
        </label>
        <Field label="DB 비밀번호">
          <input id="dump-password" ref={password} type="password" autoComplete="off" placeholder="비워두면 저장된 비밀번호 사용" />
        </Field>
        <small className="muted">비밀번호는 이번 작업에만 쓰고 저장하지 않습니다. 명령줄에도 넣지 않습니다.</small>
        <p id="dump-error" className="error" role="alert">{error}</p>
        <div className="dialog-actions">
          <button type="button" data-close="dump-dialog" onClick={close}>취소</button>
          <Button variant="primary" id="dump-run" type="submit">{restore ? '복원 미리보기' : '백업 파일 만들기'}</Button>
        </div>
      </form>
    </dialog>
  );
}
