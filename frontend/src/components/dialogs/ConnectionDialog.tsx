import {useEffect, useRef, useState, type FormEvent} from 'react';
import {api} from '../../api';
import {ensureSshHostKey, refreshDetail, revokeKnowledgeLookup, route, selectConnection} from '../../connections';
import {blocked, get, loadState, notice, runBusy, set, useStore, type Connection, type ConnectionForm} from '../../store';
import {useDialog} from '../../useDialog';
import {Button, Check, DialogHeading, Field} from '../ui';

interface Draft {
  id: string; name: string; environment: string; company: string; project: string; engine: string; port: string;
  host: string; database: string; user: string; password: string; savePassword: boolean; allowWrites: boolean;
  tls: string; caFile: string; sshEnabled: boolean; sshHost: string; sshPort: string; sshUser: string; sshKeyFile: string;
  k8sEnabled: boolean; k8sContext: string; k8sNamespace: string; k8sService: string;
  allowedSchemas: string; sourceRoot: string; sourcePaths: string;
}

const BLANK: Draft = {
  id: '', name: '', environment: 'development', company: '', project: '', engine: 'mariadb', port: '3306',
  host: '', database: '', user: '', password: '', savePassword: false, allowWrites: false,
  tls: 'disable', caFile: '', sshEnabled: false, sshHost: '', sshPort: '22', sshUser: '', sshKeyFile: '',
  k8sEnabled: false, k8sContext: '', k8sNamespace: '', k8sService: '',
  allowedSchemas: '', sourceRoot: '', sourcePaths: '',
};

const CLOSED: ConnectionForm = {mode: 'new', source: null, k8s: false, nonce: 0};

// Settings of an existing connection (or the one being duplicated); never a password.
function initial(form: ConnectionForm): Draft {
  const c = form.source;
  if (!c) return {...BLANK, k8sEnabled: form.k8s};
  const text = (value: unknown) => value === undefined || value === null ? '' : String(value);
  const draft: Draft = {
    ...BLANK,
    id: c.id, name: c.name, environment: c.environment, company: text(c.company), project: text(c.project), engine: c.engine,
    port: text(c.port), host: text(c.host), database: text(c.database), user: text(c.user), tls: c.tls || 'disable', caFile: text(c.caFile),
    sourceRoot: text(c.sourceRoot), savePassword: !!c.savePassword, allowWrites: !!c.allowWrites,
    sourcePaths: (c.sourcePaths || []).join('\n'), allowedSchemas: (c.allowedSchemas || []).join('\n'),
    sshEnabled: !!c.ssh?.enabled, sshHost: text(c.ssh?.host), sshPort: text(c.ssh?.port ?? 22), sshUser: text(c.ssh?.user), sshKeyFile: text(c.ssh?.keyFile),
    k8sEnabled: !!c.k8s?.enabled, k8sContext: c.k8s?.context || '', k8sNamespace: c.k8s?.namespace || '', k8sService: c.k8s?.enabled ? c.host : '',
  };
  if (form.mode === 'duplicate') return {...draft, id: '', name: (c.name || '') + ' (복사본)', savePassword: false};
  return draft;
}

// The request body for POST /api/connections and /api/connections/test.
function requestValue(d: Draft) {
  const lines = (text: string) => text.split('\n').map(x => x.trim()).filter(Boolean);
  const database = d.database.trim();
  let allowedSchemas = lines(d.allowedSchemas);
  if (!allowedSchemas.length) allowedSchemas = d.engine === 'postgres' ? ['public'] : database ? [database] : [];
  const value: Record<string, unknown> & {ssh: Connection['ssh']} = {
    id: d.id, name: d.name, environment: d.environment, company: d.company, project: d.project, engine: d.engine,
    port: Number(d.port), host: d.k8sEnabled ? d.k8sService.trim() : d.host, database, user: d.user, password: d.password,
    savePassword: d.savePassword, allowWrites: d.allowWrites, tls: d.tls, caFile: d.caFile,
    allowedSchemas, sourceRoot: d.sourceRoot, sourcePaths: lines(d.sourcePaths),
    ssh: {enabled: d.sshEnabled, host: d.sshHost, port: Number(d.sshPort || 22), user: d.sshUser, keyFile: d.sshKeyFile},
    k8s: {enabled: d.k8sEnabled, context: d.k8sContext.trim(), namespace: d.k8sNamespace.trim()},
  };
  if (!d.password) delete value.password;
  if (!d.id) delete value.id;
  return value;
}

type K8sContext = {name: string; namespace?: string};
type K8sService = {name: string; ports: number[]};

// Kubernetes mode: host/port mirror the chosen service. Context → namespace → service lists come from kubectl;
// every field also accepts typed values, since listing namespaces may be forbidden on a cluster.
function useKubernetes(draft: Draft) {
  const latest = useRef(draft);
  latest.current = draft;
  const [contexts, setContexts] = useState<K8sContext[]>([]);
  const [namespaces, setNamespaces] = useState<string[]>([]);
  const [services, setServices] = useState<K8sService[]>([]);
  const [status, setStatus] = useState('');
  // `values` gives the context and namespace when they are being changed in the same event.
  const load = async (kind: 'contexts' | 'namespaces' | 'services', values?: {context: string; namespace: string}) => {
    const context = (values?.context ?? latest.current.k8sContext).trim(), namespace = (values?.namespace ?? latest.current.k8sNamespace).trim();
    if (kind !== 'contexts' && (!context || (kind === 'services' && !namespace))) return;
    let result: {contexts?: K8sContext[]; namespaces?: string[]; services?: K8sService[]} = {}, error = '';
    try {
      result = await api('/kubernetes', kind === 'contexts' ? {} : kind === 'namespaces' ? {context} : {context, namespace});
    } catch (e) {
      error = (e as Error).message;
    }
    // An answer for values the user has since changed is dropped.
    const now = latest.current;
    if (kind !== 'contexts' && (context !== now.k8sContext.trim() || (kind === 'services' && namespace !== now.k8sNamespace.trim()))) return;
    setStatus(error);
    if (kind === 'contexts') setContexts(result.contexts || []);
    else if (kind === 'namespaces') setNamespaces(result.namespaces || []);
    else setServices(result.services || []);
  };
  return {contexts, namespaces, services, status, setStatus, setNamespaces, setServices, load};
}

function ConnectionFormBody({form}: {form: ConnectionForm}) {
  const [draft, setDraft] = useState(() => initial(form));
  const [error, setError] = useState('');
  const [test, setTest] = useState<{text: string; error: boolean}>({text: '', error: false});
  const [k8sOpen, setK8sOpen] = useState(draft.k8sEnabled);
  const k8s = useKubernetes(draft);
  const isBlocked = useStore(blocked);
  const busyKey = useStore(state => state.busyKey);
  const lookupAlways = useStore(state => form.mode === 'edit' && !!state.detail?.knowledgeLookup?.always);
  const formRef = useRef<HTMLFormElement>(null);
  const postgres = draft.engine === 'postgres';
  // Any edit makes an earlier test result stale.
  const update = (changes: Partial<Draft>) => {
    setDraft(current => ({...current, ...changes}));
    setTest({text: '', error: false});
  };
  const text = (name: keyof Draft) => ({name, value: draft[name] as string, onChange: (event: {target: {value: string}}) => update({[name]: event.target.value})});
  const check = (name: keyof Draft) => ({name, type: 'checkbox', checked: draft[name] as boolean, onChange: (event: {target: {checked: boolean}}) => update({[name]: event.target.checked})});
  // Kubernetes mode replaces the host with the service; SSH does not apply.
  const setK8sMode = (on: boolean, changes: Partial<Draft> = {}) => {
    update({...changes, k8sEnabled: on, ...(on ? {sshEnabled: false} : {})});
    setK8sOpen(on);
    k8s.setStatus('');
  };
  useEffect(() => { if (draft.k8sEnabled) { k8s.load('contexts'); k8s.load('namespaces'); k8s.load('services'); } }, [draft.k8sEnabled]);
  // Context and namespace lists follow a committed value (the native change event), not every keystroke.
  const contextRef = useRef<HTMLInputElement>(null), namespaceRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const context = contextRef.current!, namespace = namespaceRef.current!;
    const onContext = () => {
      const found = k8s.contexts.find(c => c.name === context.value.trim());
      const values = {context: context.value, namespace: namespace.value || found?.namespace || ''};
      if (values.namespace !== namespace.value) update({k8sNamespace: values.namespace});
      k8s.setNamespaces([]);
      k8s.setServices([]);
      k8s.load('namespaces', values);
      k8s.load('services', values);
    };
    const onNamespace = () => { k8s.setServices([]); k8s.load('services'); };
    context.addEventListener('change', onContext);
    namespace.addEventListener('change', onNamespace);
    return () => { context.removeEventListener('change', onContext); namespace.removeEventListener('change', onNamespace); };
  });
  const onService = (value: string) => {
    if (!draft.k8sEnabled) { update({k8sService: value}); return; }
    const host = value.trim(), service = k8s.services.find(s => s.name === host);
    if (!service) { update({k8sService: value, host}); return; }
    const port = service.ports.find(p => p === 3306 || p === 5432) || service.ports[0];
    update({k8sService: value, host, port: String(port), ...(port === 3306 || port === 5432 ? {engine: port === 5432 ? 'postgres' : 'mariadb'} : {})});
  };
  const close = () => set({connectionForm: null});
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (get().busy) return;
    const value = requestValue(draft);
    runBusy('connection-save', '연결을 저장하는 중…', async () => {
      try {
        const c = await api<Connection>('/connections', value);
        await loadState();
        close();
        await selectConnection(c.id);
        const issue = get().notice;
        if (issue?.error) {
          // The save succeeded even when SSH trust was declined before selecting the new revision.
          if (get().active === c.id && get().detail?.connection.revision !== c.revision) await refreshDetail();
          notice('연결 설정은 저장했습니다. ' + issue.text, true);
        } else notice('연결을 저장했습니다.');
      } catch (e) {
        setError((e as Error).message);
        throw e;
      }
    });
  };
  const testConnection = () => {
    if (get().busy || !formRef.current!.reportValidity()) return;
    const value = requestValue(draft);
    runBusy('test-connection', '입력한 설정으로 DB 연결을 확인하는 중…', async () => {
      setTest({text: '연결 확인 중…', error: false});
      try {
        await ensureSshHostKey(value.ssh);
        const result = await api<{version: string}>('/connections/test', value);
        setTest({text: '연결 성공 · ' + result.version + ' · 설정은 저장하지 않았습니다.', error: false});
        notice('연결 테스트가 완료되었습니다.');
      } catch (e) {
        setTest({text: '연결 실패 · ' + (e as Error).message, error: true});
        throw e;
      }
    });
  };
  const remove = () => {
    const c = get().detail!.connection;
    if (!window.confirm('“' + c.name + '” 연결과 이 연결의 개인 노트·기록 및 미저장 셀 변경을 삭제할까요? 원격 DB와 원본 문서는 유지됩니다.')) return;
    runBusy('delete-connection', '연결을 삭제하는 중…', async () => {
      await api(route(), undefined, 'DELETE');
      set(state => {
        const resultTabs = state.resultTabs.filter(t => t.connectionId !== c.id);
        return {active: null, detail: null, resultTabs, activeResultId: resultTabs.some(t => t.id === state.activeResultId) ? state.activeResultId : null};
      });
      close();
      await loadState();
      notice('연결을 삭제했습니다.');
    });
  };
  const label = (key: string, idle: string) => busyKey === key ? '처리 중…' : idle;
  const title = form.mode === 'edit' ? '연결 설정' : form.mode === 'duplicate' ? '연결 복제' : form.k8s ? '새 Kubernetes 연결' : '새 연결';
  return (
    <form id="connection-form" ref={formRef} className={draft.k8sEnabled ? 'k8s-mode' : undefined} inert={isBlocked} onSubmit={submit}>
      <DialogHeading eyebrow="CONNECTION SETTINGS" title={title} titleId="form-title" onClose={close} closeProps={{'data-close': "connection-dialog"}} />
      <input type="hidden" {...text('id')} />
      <details id="k8s-settings" open={k8sOpen} onToggle={event => setK8sOpen(event.currentTarget.open)}>
        <summary>Kubernetes · kubectl port-forward</summary>
        <Check name="k8sEnabled" checked={draft.k8sEnabled} onChange={event => setK8sMode(event.target.checked, event.target.checked ? {host: draft.k8sService.trim()} : {})}>Kubernetes 서비스로 연결</Check>
        <div className="form-grid">
          <Field label="컨텍스트">
            <input ref={contextRef} {...text('k8sContext')} list="k8s-contexts" autoComplete="off" placeholder="kubeconfig 컨텍스트" required={draft.k8sEnabled} />
          </Field>
          <Field label="네임스페이스">
            <input ref={namespaceRef} {...text('k8sNamespace')} list="k8s-namespaces" autoComplete="off" required={draft.k8sEnabled} />
          </Field>
          <Field label="서비스">
            <input name="k8sService" value={draft.k8sService} onChange={event => onService(event.target.value)} list="k8s-services" autoComplete="off" placeholder="DB 서비스 이름" required={draft.k8sEnabled} />
          </Field>
        </div>
        <datalist id="k8s-contexts">{k8s.contexts.map(c => <option key={c.name} value={c.name} label={c.namespace} />)}</datalist>
        <datalist id="k8s-namespaces">{k8s.namespaces.map(n => <option key={n} value={n} />)}</datalist>
        <datalist id="k8s-services">{k8s.services.map(s => <option key={s.name} value={s.name} label={s.ports.join(', ')} />)}</datalist>
        <small>선택한 컨텍스트를 고정해 사용하며, 터미널의 현재 컨텍스트가 바뀌어도 따라가지 않습니다. 서비스를 고르면 서비스 포트와 DB 엔진이 채워집니다. 내 PC 쪽 포트는 연결할 때마다 자동으로 잡으므로 정할 필요가 없습니다. 클러스터 로그인은 터미널의 kubectl 설정을 그대로 씁니다.</small>
        <p id="k8s-status" className="error" role="status" aria-live="polite">{k8s.status}</p>
      </details>
      <div className="form-grid">
        <Field label="연결 이름">
          <input {...text('name')} required placeholder="서비스 개발 DB" />
        </Field>
        <Field label="환경">
          <select {...text('environment')}>
            <option value="development">개발</option>
            <option value="staging">스테이징</option>
            <option value="production">운영</option>
          </select>
        </Field>
        <Field label="회사">
          <input {...text('company')} placeholder="회사 이름" />
        </Field>
        <Field label="프로젝트">
          <input {...text('project')} placeholder="프로젝트 이름" />
        </Field>
        <Field label="DB 엔진">
          <select name="engine" value={draft.engine} onChange={event => update({engine: event.target.value, port: event.target.value === 'postgres' ? '5432' : '3306'})}>
            <option value="mariadb">MariaDB</option>
            <option value="postgres">PostgreSQL</option>
          </select>
        </Field>
        <Field label={<span id="port-label">{draft.k8sEnabled ? '서비스 포트' : '포트'}</span>}>
          <input {...text('port')} type="number" min="1" max="65535" required />
        </Field>
        <Field label="DB 호스트">
          <input {...text('host')} required={!draft.k8sEnabled} placeholder="localhost" />
        </Field>
        <Field label={<span id="database-label">{postgres ? '데이터베이스 (필수)' : '기본 데이터베이스 (선택)'}</span>} helpId="database-help"
          help={postgres ? '접속할 DB를 지정하세요.' : '비워 두고 저장할 수 있습니다. 저장 후 탐색기에서 조회할 DB를 선택하세요.'}>
          <input {...text('database')} required={postgres} placeholder={postgres ? '접속할 데이터베이스' : '비워두면 기본 DB 없이 연결'} />
        </Field>
        <Field label="사용자">
          <input {...text('user')} required autoComplete="off" />
        </Field>
        <Field label="비밀번호">
          <input {...text('password')} type="password" autoComplete="new-password" placeholder="수정 시 비워두면 기존 값 유지" />
        </Field>
      </div>
      <Check {...check('savePassword')}>비밀번호를 시스템 Keychain에 저장</Check>
      <p id="knowledge-lookup-setting" className="panel-description" hidden={!lookupAlways}>
        {"참조 & 개인노트 대화의 읽기 조회를 이 DB에서 항상 허용하고 있습니다. "}
        <Button variant="quiet" id="revoke-knowledge-lookup" onClick={revokeKnowledgeLookup}>허용 해제</Button>
      </p>
      <Check className="write-option" {...check('allowWrites')}>이 연결에서 검토 후 데이터 변경 허용</Check>
      <div className="form-grid">
        <Field label="TLS">
          <select {...text('tls')}>
            <option value="disable">사용 안 함</option>
            <option value="verify">인증서 검증</option>
          </select>
        </Field>
        <Field label="CA 인증서 파일 경로">
          <input {...text('caFile')} placeholder="/path/to/ca.pem" />
        </Field>
      </div>
      <details>
        <summary>SSH 터널 · 키 또는 ssh-agent</summary>
        <label className="check">
          <input name="sshEnabled" type="checkbox" checked={draft.sshEnabled} onChange={event => {
            if (event.target.checked && draft.k8sEnabled) setK8sMode(false, {sshEnabled: true});
            else update({sshEnabled: event.target.checked});
          }} />
          SSH 터널 사용
        </label>
        <div className="form-grid">
          <Field label="SSH 호스트">
            <input {...text('sshHost')} required={draft.sshEnabled} />
          </Field>
          <Field label="SSH 포트">
            <input {...text('sshPort')} type="number" min="1" max="65535" />
          </Field>
          <Field label="SSH 사용자">
            <input {...text('sshUser')} required={draft.sshEnabled} />
          </Field>
          <Field label="키 파일 경로 (선택)">
            <input {...text('sshKeyFile')} placeholder="비워두면 ssh-agent 사용" />
          </Field>
        </div>
        <small>처음 연결할 때 서버의 호스트 키 지문을 확인한 후 ~/.ssh/known_hosts에 등록할 수 있습니다.</small>
      </details>
      <label>
        조회할 데이터베이스/스키마 · 직접 입력 (줄바꿈 구분)
        <textarea {...text('allowedSchemas')} rows={2} placeholder="비워두면 MariaDB: 선택한 DB / PostgreSQL: public" />
      </label>
      <small>MariaDB는 데이터베이스 이름, PostgreSQL은 스키마 이름을 입력합니다. MariaDB는 비워 두고 저장한 뒤 탐색기에서 DB 목록을 불러와 선택할 수 있습니다. 선택한 범위만 조회합니다.</small>
      <details>
        <summary>참조 문서 범위</summary>
        <Field label="원본 폴더">
          <input {...text('sourceRoot')} placeholder="/path/to/documents" />
        </Field>
        <Button variant="quiet" id="suggest-davinci" onClick={() => update({
          sourceRoot: get().defaultSource || '/Users/selee/dev/davinci-ragllm-documents/src_docs',
          sourcePaths: '050_데이터 설계\n040_시스템 아키텍처/040-090_Database',
        })}>DAVinCI 문서 경로 채우기</Button>
        <label>
          하위 경로 (한 줄에 하나)
          <textarea {...text('sourcePaths')} rows={3} placeholder="050_데이터 설계" />
        </label>
        <small>연결마다 별도로 설정합니다. 원본은 읽기 전용입니다.</small>
      </details>
      <p id="form-test-status" role="status" aria-live="polite" className={test.error ? 'error' : undefined}>{test.text}</p>
      <p id="form-error" className="error" role="alert">{error}</p>
      <div className="dialog-actions">
        <button id="test-connection" type="button" onClick={testConnection}>{label('test-connection', '연결 테스트')}</button>
        <Button variant="danger" id="delete-connection" hidden={form.mode !== 'edit'} onClick={remove}>{label('delete-connection', '연결 삭제')}</Button>
        <button type="button" data-close="connection-dialog" onClick={close}>취소</button>
        <Button variant="primary" type="submit">{label('connection-save', '연결 저장')}</Button>
      </div>
    </form>
  );
}

export function SshHostKeyDialog() {
  const key = useStore(state => state.sshHostKey);
  const ref = useDialog(key !== null);
  const decide = (trust: boolean) => {
    set({sshHostKey: null});
    key?.decide(trust);
  };
  return (
    <dialog id="ssh-host-key-dialog" ref={ref} aria-labelledby="ssh-host-key-title"
      onCancel={event => { event.preventDefault(); decide(false); }}>
      <DialogHeading title="SSH 호스트 키 확인" titleId="ssh-host-key-title" onClose={() => decide(false)} />
      <p>처음 연결하는 서버입니다. 서버 관리자가 알려준 지문과 일치할 때만 등록하세요.</p>
      <dl>
        <dt>SSH 서버</dt><dd>{key?.host}:{key?.port}</dd>
        <dt>키 종류</dt><dd>{key?.algorithm}</dd>
        <dt>지문</dt><dd><code>{key?.fingerprint}</code></dd>
      </dl>
      <small>등록하면 이 Mac에서 <code>~/.ssh/known_hosts</code>를 사용하는 다른 앱도 이 키를 신뢰합니다.</small>
      <div className="dialog-actions">
        <Button onClick={() => decide(false)}>취소</Button>
        <Button variant="primary" onClick={() => decide(true)}>등록하고 연결</Button>
      </div>
    </dialog>
  );
}

export function ConnectionDialog() {
  const form = useStore(state => state.connectionForm);
  const ref = useDialog(form !== null);
  return (
    <dialog id="connection-dialog" ref={ref}
      onCancel={event => { if (get().busy) event.preventDefault(); }}
      onClose={() => set({connectionForm: null})}>
      {/* Kept while closed, like the rest of the page's markup; each opening starts a fresh form. */}
      <ConnectionFormBody key={form?.nonce ?? 0} form={form ?? CLOSED} />
    </dialog>
  );
}
