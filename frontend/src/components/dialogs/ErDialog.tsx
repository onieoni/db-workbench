import {useEffect, useRef, useState} from 'react';
import {ErDiagram, type ErModel, type ErView} from '../../legacy';
import {formatDate, notice, set, useStore} from '../../store';
import {saveFile, stamp} from '../../tools';
import {useDialog} from '../../useDialog';

// ER diagram from the collected snapshot (no DB call): around a table (1–2 FK steps) or a whole schema.
export function ErDialog() {
  const er = useStore(state => state.er);
  const ref = useDialog(er !== null);
  const canvas = useRef<HTMLDivElement>(null);
  const view = useRef<ErView | null>(null), model = useRef<ErModel | null>(null);
  // The table clicked last; the next "주변" view is drawn around it (no redraw on click).
  const selected = useRef<string | null>(null);
  const [hops, setHops] = useState(0);
  const [meta, setMeta] = useState('');
  useEffect(() => {
    if (!er) return;
    selected.current = er.focus;
    setHops(er.focus ? 1 : 0);
  }, [er]);
  useEffect(() => {
    if (!er) return;
    const element = canvas.current!, tables = er.schema.tables || [], focus = hops ? selected.current : null;
    const empty = (text: string) => { const div = document.createElement('div'); div.className = 'empty'; div.textContent = text; element.replaceChildren(div); view.current = null; };
    const next = ErDiagram.layout(hops ? tables : tables.filter(t => t.schema === er.scope), {focus, hops: hops || 1});
    model.current = next;
    if (next.tooMany) { setMeta(''); return empty('테이블이 ' + next.tooMany + '개라 한 화면에 그리지 않습니다(최대 ' + next.limit + '개). 테이블 우클릭의 주변 보기를 사용하세요.'); }
    setMeta('테이블 ' + next.nodes.length + '개 · 관계 ' + next.edges.length + '개' + (next.external ? ' · 범위 밖 참조 ' + next.external + '개 생략' : '')
      + ' · 수집 ' + (er.schema.collectedAt ? formatDate(er.schema.collectedAt) : '시각 없음') + ' · 수집한 FK만 표시');
    if (!next.nodes.length) return empty('표시할 테이블이 없습니다. 탐색기 ↻로 구조를 수집하세요.');
    const byKey = new Map(tables.map(t => [t.schema + '.' + t.name, t]));
    view.current = ErDiagram.mount(element, next, {
      onSelect: key => { selected.current = key; },
      onOpen: key => { const table = byKey.get(key); if (table) set({tableProperties: {connection: er.connection, table, schema: er.schema}}); },
    });
  }, [er, hops]);
  const close = () => { set({er: null}); canvas.current?.replaceChildren(); view.current = null; model.current = null; };
  const title = er ? hops ? selected.current + ' 주변' : er.scope + ' 전체' : '';
  return (
    <dialog id="er-dialog" aria-labelledby="er-title" ref={ref} onClose={close}>
      <div className="dialog-heading">
        <div>
          <div className="eyebrow">ER DIAGRAM · READ ONLY</div>
          <h2 id="er-title">{title}</h2>
          <small id="er-meta" className="muted">{meta}</small>
        </div>
        <button data-close="er-dialog" type="button" aria-label="닫기" onClick={() => ref.current?.close()}>✕</button>
      </div>
      <div className="er-toolbar" role="toolbar" aria-label="ER 다이어그램 도구">
        <label className="er-scope">
          {"범위 "}
          <select id="er-hops" value={String(hops)} onChange={event => {
            const next = Number(event.target.value);
            if (next && !selected.current) { notice('주변 보기는 기준 테이블이 필요합니다. 다이어그램에서 테이블을 먼저 클릭하세요.', true); return; }
            setHops(next);
          }}>
            <option value="1">주변 1단계</option>
            <option value="2">주변 2단계</option>
            <option value="0">스키마 전체</option>
          </select>
        </label>
        <button id="er-zoom-in" type="button" className="quiet" aria-label="확대" onClick={() => view.current?.zoomIn()}>＋</button>
        <button id="er-zoom-out" type="button" className="quiet" aria-label="축소" onClick={() => view.current?.zoomOut()}>－</button>
        <button id="er-fit" type="button" className="quiet" onClick={() => view.current?.fit()}>맞춤</button>
        <button id="er-save" type="button" className="quiet" onClick={() => {
          const current = model.current;
          if (!er || !current?.nodes.length) return;
          saveFile(new Blob([ErDiagram.svg(current)], {type: 'image/svg+xml'}), 'er-' + (hops ? selected.current! : er.scope).replace(/[^\w.-]+/g, '_') + '-' + stamp() + '.svg');
        }}>SVG 저장</button>
        <small className="muted">드래그로 이동 · 휠로 확대 · 테이블 클릭 강조 · 더블클릭/Enter 속성 보기</small>
      </div>
      {/* Drawn by er-diagram.js. */}
      <div id="er-canvas" className="er-canvas" ref={canvas}></div>
    </dialog>
  );
}
