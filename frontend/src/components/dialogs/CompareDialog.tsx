import {useEffect, useState} from 'react';
import {api} from '../../api';
import {formatDate, runBusy, set, useStore} from '../../store';
import {useDialog} from '../../useDialog';
import {Button, IconButton, Field} from '../ui';

interface Comparison {
  left: {label: string; collectedAt: string}; right: {label: string; collectedAt: string};
  same: number; changed: {table: string; details: string[]; diff?: string}[]; onlyLeft: string[]; onlyRight: string[]; crossEngine?: boolean;
}

// Schema compare: the server diffs the stored snapshots of two scopes (or this scope's previous collection).
export function CompareDialog() {
  const compare = useStore(state => state.compare);
  const connections = useStore(state => state.connections);
  const running = useStore(state => state.busyKey === 'compare-run');
  const ref = useDialog(compare !== null);
  const [target, setTarget] = useState('previous');
  const [result, setResult] = useState<Comparison | null>(null);
  const [error, setError] = useState('');
  useEffect(() => { setTarget('previous'); setResult(null); setError(''); }, [compare]);
  const source = connections.find(c => c.id === compare?.connectionId);
  const options = compare ? connections.flatMap(c => (c.allowedSchemas || []).filter(s => !(c.id === compare.connectionId && s === compare.scope))
    .map(s => ({value: JSON.stringify({connection: c.id, scope: s}), label: c.name + ' · ' + s + (c.engine !== source?.engine ? ' (' + c.engine + ')' : '')}))) : [];
  const run = () => runBusy('compare-run', '수집한 구조를 비교하는 중…', async () => {
    const {connectionId, scope} = compare!;
    try {
      setResult(await api<Comparison>('/connections/' + encodeURIComponent(connectionId) + '/schema-compare', {scope, target: target === 'previous' ? {previous: true} : JSON.parse(target)}));
      setError('');
    } catch (e) {
      setError((e as Error).message);
      setResult(null);
    }
  });
  const r = result;
  const summary = error || (r ? '왼쪽 ' + r.left.label + ' (' + formatDate(r.left.collectedAt) + ') ↔ 오른쪽 ' + r.right.label + ' (' + formatDate(r.right.collectedAt) + ') · 같음 ' + r.same
    + ' · 다름 ' + r.changed.length + ' · 왼쪽에만 ' + r.onlyLeft.length + ' · 오른쪽에만 ' + r.onlyRight.length + (r.crossEngine ? ' · 엔진이 달라 컬럼만 비교' : '') : '');
  const group = (title: string, names: string[]) => names.length ? <section className="compare-group"><h3>{title + ' (' + names.length + ')'}</h3><p>{names.join(', ')}</p></section> : null;
  return (
    <dialog id="compare-dialog" aria-labelledby="compare-title" ref={ref} onClose={() => set({compare: null})}>
      <div className="dialog-heading">
        <div>
          <div className="eyebrow">SCHEMA COMPARE · READ ONLY</div>
          <h2 id="compare-title">{compare ? (source?.name || '') + ' · ' + compare.scope : ''}</h2>
          <small className="muted">탐색기에서 마지막으로 수집한 구조끼리 비교합니다. DB를 조회하지 않습니다.</small>
        </div>
        <IconButton label="닫기" data-close="compare-dialog" onClick={() => ref.current?.close()}>✕</IconButton>
      </div>
      <div className="compare-target">
        <Field label="비교 대상">
          <select id="compare-target" value={target} onChange={event => setTarget(event.target.value)}>
            {compare && <option value="previous">{'이 ' + compare.scope + '의 지난 수집 시점'}</option>}
            {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
        </Field>
        <Button variant="primary" id="compare-run" disabled={running} onClick={run}>{running ? '처리 중…' : '비교'}</Button>
      </div>
      <p id="compare-summary" role="status">{summary}</p>
      <div id="compare-result" className="compare-result" tabIndex={0}>
        {r && <>
          {group('왼쪽에만 있는 테이블', r.onlyLeft)}
          {group('오른쪽에만 있는 테이블', r.onlyRight)}
          {r.changed.map(item => (
            <details key={item.table} className="compare-table">
              <summary>{item.table + ' · ' + item.details.length + '개 차이'}</summary>
              <ul>{item.details.map((d, i) => <li key={i}>{d}</li>)}</ul>
              {item.diff && <pre className="ddl-body compare-diff">{item.diff.split('\n').map((line, i) => (
                <span key={i} className={/^\+(?!\+\+)/.test(line) ? 'diff-add' : /^-(?!--)/.test(line) ? 'diff-del' : ''}>{line + '\n'}</span>
              ))}</pre>}
            </details>
          ))}
          {!r.changed.length && !r.onlyLeft.length && !r.onlyRight.length && <p className="muted">두 구조가 같습니다.</p>}
        </>}
      </div>
    </dialog>
  );
}
