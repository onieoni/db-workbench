import {useEffect, useRef, type KeyboardEvent} from 'react';
import {confirmWrite, previewExpiry} from '../../query';
import {blocked, get, set, useStore} from '../../store';
import {useDialog} from '../../useDialog';
import {Button, IconButton, EmptyState} from '../ui';

const ENVIRONMENTS: Record<string, string> = {development: '개발', staging: '스테이징', production: '운영'};
const cellText = (value: string | null | undefined) => value === null ? 'NULL' : value === '' ? '(빈 문자열)' : value ?? '';

// Target rows of the preview as a plain table.
function Rows({data}: {data: {columns?: (string | {name: string})[]; rows?: unknown[]; rowCount?: number}}) {
  if (!data.columns?.length) return <EmptyState>{data.rowCount ? '결과 ' + data.rowCount + '행' : '조회 결과가 없습니다.'}</EmptyState>;
  const names = data.columns.map(c => typeof c === 'string' ? c : c.name);
  const shown = (value: unknown) => value === null ? 'NULL' : typeof value === 'object' ? JSON.stringify(value) : String(value ?? '');
  return (
    <>
      <table>
        <thead><tr>{names.map((name, i) => <th key={i}>{name}</th>)}</tr></thead>
        <tbody>
          {(data.rows || []).map((row, r) => (
            <tr key={r}>{names.map((name, i) => {
              const text = shown(Array.isArray(row) ? row[i] : (row as Record<string, unknown>)[name]);
              return <td key={i} title={text}>{text}</td>;
            })}</tr>
          ))}
        </tbody>
      </table>
      {!data.rows?.length && <EmptyState>조건에 맞는 행이 없습니다.</EmptyState>}
    </>
  );
}

// Review before apply: what will change, on which connection, until when. Production asks for the connection name.
export function PreviewDialog() {
  const preview = useStore(state => state.preview);
  const connection = useStore(state => state.detail?.connection);
  const isBlocked = useStore(blocked);
  const applying = useStore(state => state.busyKey === 'confirm-write');
  const ref = useDialog(preview !== null);
  const name = useRef<HTMLInputElement>(null);
  // Every new preview starts with an empty name.
  useEffect(() => { if (name.current) name.current.value = ''; }, [preview?.data]);
  const p = preview?.data, cell = preview?.cell;
  const context = p && connection ? connection.name + ' · ' + (ENVIRONMENTS[connection.environment] || '') + ' · '
    + (p.kind === 'script' ? '스크립트 ' + p.statementCount + '문장 · 대상 ' + p.rowCount + '행'
      : p.kind === 'ddl' || p.kind === 'restore' ? (p.kind === 'ddl' ? '구조 변경 ' : '') + p.action + (p.destructive ? ' · 데이터 삭제' : '')
      : p.kind + ' · 대상 ' + p.rowCount + '행') : '';
  const apply = () => confirmWrite(name.current?.value || '');
  // ⌘/Ctrl+Enter or ⌘/Ctrl+S is the same as pressing the apply button (same confirm-name check).
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.nativeEvent.isComposing || !(event.key === 'Enter' || event.key.toLowerCase() === 's')) return;
    event.preventDefault();
    if (get().preview?.armed && !get().busy) apply();
  };
  const close = () => ref.current?.close();
  return (
    <dialog id="preview-dialog" ref={ref} onKeyDown={onKeyDown}
      onCancel={event => { if (get().busy) event.preventDefault(); }}
      onClose={() => set({preview: null})}>
      <div className="dialog-heading">
        <div>
          <div className="eyebrow">REVIEW BEFORE APPLY</div>
          <h2>데이터 변경 미리보기</h2>
        </div>
        <IconButton label="닫기" data-close="preview-dialog" disabled={isBlocked} onClick={close}>✕</IconButton>
      </div>
      <p id="preview-context">{context}</p>
      <pre id="preview-sql">{p?.sql}</pre>
      <section id="cell-preview-change" hidden={!cell || Boolean(cell.grid)}>
        <strong id="cell-preview-column">{cell && !cell.grid ? cell.column : ''}</strong>
        <div className="cell-change-grid">
          <div>
            <small>기존 값</small>
            <pre id="cell-before">{cell && !cell.grid ? cellText(cell.original) : ''}</pre>
          </div>
          <div>
            <small>변경할 값</small>
            <pre id="cell-after">{cell && !cell.grid ? cellText(cell.value) : ''}</pre>
          </div>
        </div>
      </section>
      <p id="preview-notice">{preview?.notice}</p>
      <div id="preview-rows" className="table-wrap">{p && <Rows data={p} />}</div>
      <p id="preview-expiry" className="muted">{p ? previewExpiry(p) : ''}</p>
      <div id="preview-confirm-name-row" className="preview-confirm-name" hidden={!p?.requiresConfirmName}>
        <label id="preview-confirm-name-label" htmlFor="preview-confirm-name">{connection ? '운영 DB입니다. 적용하려면 연결 이름 “' + connection.name + '”을 입력하세요.' : ''}</label>
        <input id="preview-confirm-name" ref={name} autoComplete="off" spellCheck={false} />
      </div>
      <p id="preview-error" className="error" role="alert">{preview?.error}</p>
      <div className="dialog-actions">
        <button data-close="preview-dialog" disabled={isBlocked} onClick={close}>취소</button>
        <Button variant="danger-solid" id="confirm-write" title="⌘ / Ctrl + Enter" disabled={!preview?.armed || isBlocked} onClick={apply}>
          {applying ? '처리 중…' : '위 변경을 확인하고 적용'}
        </Button>
      </div>
    </dialog>
  );
}
