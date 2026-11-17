import {applyScopes, discoverScopes} from '../../connections';
import {blocked, set, useStore} from '../../store';
import {useDialog} from '../../useDialog';
import {Button, DialogHeading, EmptyState} from '../ui';

// Which DBs (MariaDB) or schemas (PostgreSQL) the explorer and queries may use. Listing them adds no access.
export function ScopeDialog() {
  const scope = useStore(state => state.scope);
  const connection = useStore(state => state.detail?.connection);
  const catalog = useStore(state => state.detail?.catalog?.schemas);
  const isBlocked = useStore(blocked);
  const busyKey = useStore(state => state.busyKey);
  const ref = useDialog(scope !== null);
  const close = () => set({scope: null});
  const postgres = connection?.engine === 'postgres';
  const selected = new Set(scope?.selected || []);
  const choices = [...new Set([...(catalog || []), ...(connection?.allowedSchemas || [])])].sort();
  // MariaDB: the connection's default DB is always included.
  const fixed = (name: string) => connection?.engine === 'mariadb' && connection.database === name;
  const toggle = (name: string, on: boolean) => set(state => ({scope: state.scope && {
    ...state.scope, selected: on ? [...state.scope.selected, name] : state.scope.selected.filter(x => x !== name),
  }}));
  return (
    <dialog id="scope-dialog" ref={ref} onClose={close}>
      <form id="scope-form" inert={isBlocked} onSubmit={event => {
        event.preventDefault();
        applyScopes(choices.filter(name => fixed(name) || selected.has(name)));
      }}>
        <DialogHeading eyebrow="EXPLORER SCOPE" title={postgres ? '스키마 선택' : 'DB 선택'} titleId="scope-title" onClose={close} closeProps={{'data-close': "scope-dialog"}} />
        <p className="panel-description">서버에서 보이는 목록을 열 때마다 새로 불러옵니다. 조회할 범위를 직접 선택하세요. 목록을 불러오는 것만으로 조회 권한이 추가되지는 않습니다.</p>
        <button id="discover-scopes" type="button" onClick={discoverScopes}>
          {busyKey === 'discover-scopes' ? '처리 중…' : postgres ? '스키마 목록 다시 불러오기' : 'DB 목록 다시 불러오기'}
        </button>
        <p id="scope-error" className="error" role="alert">{scope?.error}</p>
        <div id="scope-options">
          {!choices.length
            ? <EmptyState>목록을 불러오면 선택할 범위가 표시됩니다.</EmptyState>
            : choices.map(name => (
              <label key={name} className="check">
                <input type="checkbox" value={name} checked={fixed(name) || selected.has(name)} disabled={fixed(name)} onChange={event => toggle(name, event.target.checked)} />
                <span>{name + (fixed(name) ? ' · 기본 DB' : '')}</span>
              </label>
            ))}
        </div>
        <div className="dialog-actions">
          <button type="button" data-close="scope-dialog" onClick={close}>취소</button>
          <Button variant="primary" id="apply-scopes" type="submit">{busyKey === 'apply-scopes' ? '처리 중…' : '적용'}</Button>
        </div>
      </form>
    </dialog>
  );
}
