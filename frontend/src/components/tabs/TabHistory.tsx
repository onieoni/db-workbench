import {refreshDetail} from '../../connections';
import {notice, runBusy, useStore} from '../../store';
import {EmptyState} from '../ui';

interface Entry {at?: string; createdAt?: string; timestamp?: string; kind?: string; action?: string; status?: string; sql?: string; error?: string}

// Audit history of the query target: what ran, when, with what result. Newest first.
export function TabHistory() {
  const tab = useStore(state => state.tab);
  const history = useStore(state => state.detail?.history as Entry[] | undefined) || [];
  const refreshing = useStore(state => state.busyKey === 'refresh-history');
  return (
    <div id="tab-history" className="tab-panel" hidden={tab !== 'history'}>
      <section className="card">
        <div className="card-heading">
          <h2>실행 기록</h2>
          <button id="refresh-history" disabled={refreshing} onClick={() => runBusy('refresh-history', '실행 기록을 가져오는 중…', async () => { await refreshDetail(); notice('실행 기록을 갱신했습니다.'); })}>
            {refreshing ? '처리 중…' : '새로고침'}
          </button>
        </div>
        <div id="history">
          {!history.length && <EmptyState>아직 실행 기록이 없습니다.</EmptyState>}
          {[...history].reverse().map((entry, i) => (
            <div key={i} className="history-item">
              <small>{[entry.at || entry.createdAt || entry.timestamp || '', entry.kind || entry.action || '', entry.status || ''].filter(Boolean).join(' · ')}</small>
              <pre>{entry.sql || JSON.stringify(entry, null, 2)}</pre>
              {entry.error && <p className="error">{entry.error}</p>}
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
