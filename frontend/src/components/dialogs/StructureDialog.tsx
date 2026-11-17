import {useState} from 'react';
import {editor, submitRequest} from '../../query';
import {SqlCompletion, type StructureColumn, type StructureDraft, type StructureIndex} from '../../sqlCompletion';
import {get, set, useStore, type Table} from '../../store';
import {useDialog} from '../../useDialog';

// Structure editor: edits a draft of the collected structure; SqlCompletion.alterSql turns only the changes into DDL,
// which goes through the editor and the normal structure-change preview. Nothing runs from this window.

function initialDraft(engine: string, table: Table): StructureDraft {
  const info = SqlCompletion.tableInfo(table, get().detail?.schema.tables);
  type Collected = {name: string; type: string; columnType?: string; nullable?: boolean; default?: unknown; comment?: string; generated?: boolean};
  return {
    name: table.name,
    columns: ((table.columns || []) as Collected[]).map(c => ({original: c.name, name: c.name, type: c.columnType || c.type, nullable: Boolean(c.nullable),
      default: SqlCompletion.editableDefault(engine, c.default), comment: c.comment || '', drop: false, generated: c.generated})),
    indexes: info.indexes.filter(x => !x.primary).map(x => ({original: x.name, name: x.name,
      columns: x.columns.length ? x.columns : [(x.definition || '').replace(/^.*\((.*)\)\s*$/, '$1')], unique: Boolean(x.unique), drop: false})),
  };
}

const text = (value: string, onChange: (v: string) => void, label: string, disabled = false) => (
  <input type="text" value={value} disabled={disabled} spellCheck={false} autoComplete="off" aria-label={label} onChange={event => onChange(event.target.value)} />
);
const check = (value: boolean, onChange: (v: boolean) => void, label: string, disabled = false) => (
  <input type="checkbox" checked={value} disabled={disabled} spellCheck={false} autoComplete="off" aria-label={label} onChange={event => onChange(event.target.checked)} />
);

function Editor({engine, table}: {engine: string; table: Table}) {
  const [draft, setDraft] = useState(() => initialDraft(engine, table));
  const result = SqlCompletion.alterSql(engine, table, draft);
  const column = (i: number, changes: Partial<StructureColumn>) => setDraft(d => ({...d, columns: d.columns.map((c, j) => j === i ? {...c, ...changes} : c)}));
  const index = (i: number, changes: Partial<StructureIndex>) => setDraft(d => ({...d, indexes: d.indexes.map((x, j) => j === i ? {...x, ...changes} : x)}));
  const focusLast = (id: string) => requestAnimationFrame(() => document.querySelector<HTMLInputElement>('#' + id + ' tbody tr:last-child input')?.focus());
  const preview = () => {
    if (result.errors.length || !result.statements.length) return;
    const sql = result.statements.join(';\n') + (result.statements.length > 1 ? ';' : '');
    (document.getElementById('structure-dialog') as HTMLDialogElement).close();
    editor.sheets.insertBlock(sql);
    submitRequest('sql', false, sql);
  };
  return (
    <>
      <label className="structure-name">
        테이블 이름
        <input id="structure-name" autoComplete="off" spellCheck={false} value={draft.name} onChange={event => { const name = event.target.value; setDraft(d => ({...d, name})); }} />
      </label>
      <div className="table-wrap structure-wrap">
        <table id="structure-columns">
          <thead>
            <tr><th>컬럼 이름</th><th>타입</th><th>NULL 허용</th><th>기본값 (SQL 식)</th><th>주석</th><th>삭제</th></tr>
          </thead>
          <tbody>
            {draft.columns.map((c, i) => {
              // Labels keep the name the row started with, so typing a new name does not rename the fields under the cursor.
              const locked = Boolean(c.generated), label = c.original || '새 컬럼';
              return (
                <tr key={c.original ?? 'new-' + i} className={c.drop ? 'structure-dropped' : undefined} title={locked ? '생성 컬럼은 이 편집기에서 바꾸지 않습니다.' : undefined}>
                  <td>{text(c.name, v => column(i, {name: v}), label + ' 이름', locked)}</td>
                  <td>{text(c.type, v => column(i, {type: v}), label + ' 타입', locked)}</td>
                  <td>{check(c.nullable, v => column(i, {nullable: v}), label + ' NULL 허용', locked)}</td>
                  <td>{text(c.default, v => column(i, {default: v}), label + ' 기본값', locked)}</td>
                  <td>{text(c.comment, v => column(i, {comment: v}), label + ' 주석', locked)}</td>
                  <td>{c.original ? check(c.drop, v => column(i, {drop: v}), label + ' 삭제')
                    : <button type="button" className="quiet" title="추가 취소" onClick={() => setDraft(d => ({...d, columns: d.columns.filter((_, j) => j !== i)}))}>✕</button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <button id="structure-add-column" type="button" className="quiet" onClick={() => {
        setDraft(d => ({...d, columns: [...d.columns, {original: null, name: '', type: '', nullable: true, default: '', comment: '', drop: false}]}));
        focusLast('structure-columns');
      }}>＋ 컬럼 추가</button>
      <h3 className="structure-heading">인덱스</h3>
      <div className="table-wrap structure-wrap">
        <table id="structure-indexes">
          <thead>
            <tr><th>이름</th><th>컬럼 (쉼표 구분)</th><th>UNIQUE</th><th>삭제</th></tr>
          </thead>
          <tbody>
            {draft.indexes.map((x, i) => x.original ? (
              <tr key={x.original} className={x.drop ? 'structure-dropped' : undefined}>
                <td><span>{x.name}</span></td>
                <td><span>{x.columns.join(', ')}</span></td>
                <td><span>{x.unique ? 'UNIQUE' : ''}</span></td>
                <td>{check(x.drop, v => index(i, {drop: v}), (x.name || '새 인덱스') + ' 삭제')}</td>
              </tr>
            ) : (
              <tr key={'new-' + i}>
                <td>{text(x.name, v => index(i, {name: v}), '새 인덱스 이름')}</td>
                <td>{text(x.columns.join(', '), v => index(i, {columns: v.split(',').map(s => s.trim()).filter(Boolean)}), '새 인덱스 컬럼')}</td>
                <td>{check(x.unique, v => index(i, {unique: v}), '새 인덱스 UNIQUE')}</td>
                <td><button type="button" className="quiet" title="추가 취소" onClick={() => setDraft(d => ({...d, indexes: d.indexes.filter((_, j) => j !== i)}))}>✕</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <button id="structure-add-index" type="button" className="quiet" onClick={() => {
        setDraft(d => ({...d, indexes: [...d.indexes, {original: null, name: '', columns: [], unique: false, drop: false}]}));
        focusLast('structure-indexes');
      }}>＋ 인덱스 추가</button>
      <h3 className="structure-heading">실행할 SQL</h3>
      <pre id="structure-sql" className="ddl-body">{result.errors.length ? '' : result.statements.length ? result.statements.join(';\n') + ';' : '(바뀐 내용이 없습니다)'}</pre>
      <p id="structure-error" className="error" role="alert">{result.errors.join(' ')}</p>
      <div className="dialog-actions">
        <button data-close="structure-dialog" type="button" onClick={() => (document.getElementById('structure-dialog') as HTMLDialogElement).close()}>취소</button>
        <button id="structure-preview" className="primary" type="button" disabled={Boolean(result.errors.length || !result.statements.length)} onClick={preview}>구조 변경 미리보기</button>
      </div>
    </>
  );
}

const CLOSED: Table = {schema: '', name: '', columns: []};

export function StructureDialog() {
  const structure = useStore(state => state.structure);
  const ref = useDialog(structure !== null);
  return (
    <dialog id="structure-dialog" aria-labelledby="structure-title" ref={ref} onClose={() => set({structure: null})}>
      <div className="dialog-heading">
        <div>
          <div className="eyebrow">TABLE STRUCTURE · 미리보기 후 실행</div>
          <h2 id="structure-title">{structure ? structure.table.schema + '.' + structure.table.name : ''}</h2>
          <small className="muted">마지막으로 수집한 구조 기준입니다. 바꾼 항목만 SQL이 됩니다. 기본값은 SQL 식으로 입력합니다(문자열은 '값').</small>
        </div>
        <button data-close="structure-dialog" type="button" aria-label="닫기" onClick={() => ref.current?.close()}>✕</button>
      </div>
      {/* Kept while closed (with no table), like the rest of the page's markup; each opening starts a fresh draft. */}
      <Editor key={structure?.nonce ?? 0} engine={structure?.engine ?? 'mariadb'} table={structure?.table ?? CLOSED} />
    </dialog>
  );
}
