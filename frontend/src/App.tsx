import {useEffect, useState} from 'react';

// Phase 1 placeholder: proves that the built page loads under the app's CSP and can call the local API.
export function App() {
  const [status, setStatus] = useState('불러오는 중…');
  useEffect(() => {
    fetch('/api/state', {headers: {'X-DB-Workbench': '1'}})
      .then(response => response.ok ? response.json() : Promise.reject(new Error('HTTP ' + response.status)))
      .then(state => setStatus('연결 ' + state.connections.length + '개'))
      .catch(error => setStatus('불러오지 못했습니다: ' + error.message))
      .finally(() => { document.documentElement.dataset.loaded = 'true'; });
  }, []);
  return <main id="react-root-status">DB Workbench (React) · {status}</main>;
}
