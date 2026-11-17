import {type KeyboardEvent} from 'react';
import {ResultGrid} from '../../legacy';
import {activeResult, notice, set, useStore} from '../../store';
import {useDialog} from '../../useDialog';
import {Button, IconButton} from '../ui';

// Record view: one row as column/value pairs (DBeaver's record mode), using the grid's current draft values.
export function RecordDialog() {
  const record = useStore(state => state.record);
  const ref = useDialog(record !== null);
  const tab = record?.tab, r = record?.r ?? 0, grid = tab?.grid, data = tab?.response?.result;
  const names: string[] = data ? data.columns.map((c: string | {name: string}) => typeof c === 'string' ? c : c.name) : [];
  const show = (row: number) => set({record: {tab: tab!, r: row}});
  const canPrev = Boolean(grid) && r > 0, canNext = Boolean(grid) && r < grid!.rows() - 1;
  const changed = grid ? [...grid.edits.keys()].some(k => k.startsWith(r + ':')) : false;
  // Closing returns to the same row in the grid.
  const close = () => {
    const view = record;
    set({record: null});
    if (view?.tab.grid && activeResult() === view.tab) document.getElementById('results')!.gridSelect?.(Math.min(view.r, view.tab.grid.rows() - 1), 0);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (!record || (event.target as HTMLElement).closest('button')) return;
    if ((event.key === 'ArrowUp' || event.key === 'ArrowLeft') && canPrev) { event.preventDefault(); show(r - 1); }
    else if ((event.key === 'ArrowDown' || event.key === 'ArrowRight') && canNext) { event.preventDefault(); show(r + 1); }
  };
  const copy = async () => {
    if (!grid) return;
    try {
      await navigator.clipboard.writeText(ResultGrid.formatTSV(names.map((name, c) => [name, grid.value(r, c) ?? ''])));
      notice('레코드를 복사했습니다.');
    } catch {
      notice('클립보드를 쓸 수 없습니다.', true);
    }
  };
  return (
    <dialog id="record-dialog" aria-labelledby="record-title" ref={ref} onClose={close} onKeyDown={onKeyDown}>
      <div className="dialog-heading">
        <div>
          <div className="eyebrow">RECORD · READ ONLY</div>
          <h2 id="record-title">{grid ? (tab!.title || '결과') + ' · ' + (grid.isAdded(r) ? '새 행 ' + (r - grid.base.length + 1) : (r + 1) + '행') : ''}</h2>
          <small id="record-meta" className="muted">{grid ? (r + 1) + ' / ' + grid.rows() + (grid.deleted.has(r) ? ' · 삭제 예정' : '') + (changed ? ' · 저장하지 않은 변경 포함' : '') : ''}</small>
        </div>
        <IconButton label="닫기" data-close="record-dialog" onClick={() => ref.current?.close()}>✕</IconButton>
      </div>
      <div id="record-body" className="record-body" tabIndex={0}>
        {grid && (
          <table>
            <tbody>
              {names.map((name, c) => {
                const value = grid.value(r, c), empty = value === null || value === undefined;
                const className = [empty ? 'muted' : '', grid.edits.has(r + ':' + c) ? 'record-edited' : ''].filter(Boolean).join(' ') || undefined;
                return <tr key={c}><th scope="row">{name}</th><td className={className}>{value === undefined ? '(기본값)' : value === null ? 'NULL' : value}</td></tr>;
              })}
            </tbody>
          </table>
        )}
      </div>
      <div className="dialog-actions">
        <Button variant="quiet" id="record-copy" onClick={copy}>이 레코드 복사 (TSV)</Button>
        <button id="record-prev" type="button" disabled={!canPrev} onClick={() => show(r - 1)}>‹ 이전 행</button>
        <button id="record-next" type="button" disabled={!canNext} onClick={() => show(r + 1)}>다음 행 ›</button>
      </div>
    </dialog>
  );
}
