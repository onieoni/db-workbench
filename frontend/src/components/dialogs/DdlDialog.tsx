import {useRef} from 'react';
import {notice, set, useStore} from '../../store';
import {useDialog} from '../../useDialog';
import {Button, IconButton} from '../ui';

// Read-only DDL from the stored snapshot.
export function DdlDialog() {
  const ddl = useStore(state => state.ddl);
  const ref = useDialog(ddl !== null);
  const body = useRef<HTMLPreElement>(null);
  const close = () => set({ddl: null});
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(ddl?.body || '');
      notice('DDL을 복사했습니다.');
    } catch {
      // Without clipboard access, select the text for ⌘/Ctrl+C.
      const range = document.createRange();
      range.selectNodeContents(body.current!);
      const selection = getSelection()!;
      selection.removeAllRanges();
      selection.addRange(range);
      notice('DDL이 선택되었습니다. ⌘ / Ctrl + C로 복사하세요.');
    }
  };
  return (
    <dialog id="ddl-dialog" aria-labelledby="ddl-title" ref={ref} onClose={close}>
      <div className="dialog-heading">
        <div>
          <div className="eyebrow">TABLE DDL · READ ONLY</div>
          <h2 id="ddl-title">{ddl?.title}</h2>
          <small id="ddl-meta" className="muted">{ddl?.meta}</small>
        </div>
        <IconButton label="닫기" data-close="ddl-dialog" onClick={close}>✕</IconButton>
      </div>
      <pre id="ddl-body" className="ddl-body" tabIndex={0} ref={body}>{ddl?.body}</pre>
      <div className="dialog-actions">
        <Button variant="primary" id="ddl-copy" onClick={copy}>DDL 복사</Button>
      </div>
    </dialog>
  );
}
