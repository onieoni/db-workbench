import {useEffect, useRef, useState, type ReactNode} from 'react';
import {flushSync} from 'react-dom';
import {showDdl} from '../../connections';
import {SqlCompletion} from '../../sqlCompletion';
import {engineName, formatDate, set, useStore} from '../../store';
import {useDialog} from '../../useDialog';
import {IconButton, EmptyState} from '../ui';

function Grid({headers, rows, empty}: {headers: string[]; rows: (string | number | null | undefined)[][]; empty: string}) {
  if (!rows.length) return <EmptyState>{empty}</EmptyState>;
  return (
    <div className="table-wrap">
      <table>
        <thead><tr>{headers.map(h => <th key={h}>{h}</th>)}</tr></thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>{row.map((value, j) => <td key={j} title={String(value ?? '')}>{value ?? ''}</td>)}</tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const pairs = (list: [string, string][]) => list.map(([a, b]) => a + ' → ' + b).join(', ');

// Read-only properties from the collected snapshot (no DB call); tabs move with arrow keys, Home and End.
export function TableDialog() {
  const value = useStore(state => state.tableProperties);
  const ref = useDialog(value !== null);
  const [current, setCurrent] = useState(0);
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!value) return;
    setCurrent(0);
    (tabs.current?.children[0] as HTMLElement | undefined)?.focus();
  }, [value]);
  const close = () => set({tableProperties: null});
  let views: [string, number, () => ReactNode][] = [];
  if (value) {
    const info = SqlCompletion.tableInfo(value.table, value.schema.tables);
    views = [
      ['컬럼', info.columns.length, () => <Grid headers={['#', '이름', '타입', 'NULL', '기본값', '기타']} empty="수집된 컬럼이 없습니다."
        rows={info.columns.map(x => [x.position, (x.primaryKey ? '⚿ ' : '') + x.name, x.type, x.nullable ? '허용' : 'NOT NULL', x.default ?? '', [x.generated ? '생성 컬럼' : '', x.collation || ''].filter(Boolean).join(' · ')])} />],
      ['인덱스', info.indexes.length, () => <Grid headers={['이름', '종류', '컬럼 / 정의']} empty="수집된 인덱스가 없습니다."
        rows={info.indexes.map(x => [x.name, x.primary ? '기본키' : x.unique ? '고유' : '일반', x.definition || x.columns.join(', ')])} />],
      ['FK', info.foreignKeys.length, () => <Grid headers={['참조 테이블', '컬럼 → 참조 컬럼']} empty="이 테이블에서 나가는 FK가 없습니다."
        rows={info.foreignKeys.map(x => [x.target, pairs(x.pairs)])} />],
      ['참조됨', info.referencedBy.length, () => <Grid headers={['참조하는 테이블', '그 테이블 컬럼 → 이 테이블 컬럼']} empty="수집한 범위에서 이 테이블을 참조하는 FK가 없습니다."
        rows={info.referencedBy.map(x => [x.source, pairs(x.pairs)])} />],
    ];
  }
  const select = (i: number) => {
    const k = (i + views.length) % views.length;
    flushSync(() => setCurrent(k));
    (tabs.current?.children[k] as HTMLElement | undefined)?.focus();
  };
  const table = value?.table;
  return (
    <dialog id="table-dialog" aria-labelledby="table-dialog-title" ref={ref} onClose={close}>
      <div className="dialog-heading">
        <div>
          <div className="eyebrow">TABLE PROPERTIES · READ ONLY</div>
          <h2 id="table-dialog-title">{table ? table.schema + '.' + table.name : ''}</h2>
          <small id="table-dialog-meta" className="muted">
            {value ? engineName(value.connection.engine) + ' · ' + (value.schema.collectedAt ? '수집 ' + formatDate(value.schema.collectedAt) : '수집 시각 없음') + ' · 최신 구조는 탐색기 ↻ 갱신' : ''}
          </small>
        </div>
        <IconButton label="닫기" data-close="table-dialog" onClick={close}>✕</IconButton>
      </div>
      <div id="table-dialog-tabs" className="table-dialog-tabs" role="tablist" aria-label="테이블 속성" ref={tabs}>
        {views.map(([label, count], i) => (
          <button key={label} type="button" id={'table-tab-' + i} role="tab" aria-selected={i === current} tabIndex={i === current ? 0 : -1}
            className={i === current ? 'active' : undefined} onClick={() => setCurrent(i)}
            onKeyDown={event => {
              const to = ({ArrowRight: i + 1, ArrowLeft: i - 1, Home: 0, End: views.length - 1} as Record<string, number>)[event.key];
              if (to === undefined) return;
              event.preventDefault();
              select(to);
            }}>{label + ' ' + count}</button>
        ))}
      </div>
      <div id="table-dialog-panel" className="table-dialog-panel" role="tabpanel" tabIndex={0} aria-labelledby={views.length ? 'table-tab-' + current : undefined}>
        {views[current]?.[2]()}
      </div>
      <div className="dialog-actions">
        <button id="table-dialog-ddl" type="button" onClick={() => {
          if (!value) return;
          close();
          showDdl(value.connection.id, value.table);
        }}>DDL 보기</button>
      </div>
    </dialog>
  );
}
