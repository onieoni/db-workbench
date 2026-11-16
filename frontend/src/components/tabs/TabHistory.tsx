import {useStore} from '../../store';

export function TabHistory() {
  const tab = useStore(state => state.tab);
  return (
    <div id="tab-history" className="tab-panel" hidden={tab !== 'history'}>
      <section className="card">
        <div className="card-heading">
          <h2>실행 기록</h2>
          <button id="refresh-history">새로고침</button>
        </div>
        <div id="history"></div>
      </section>
    </div>
  );
}
