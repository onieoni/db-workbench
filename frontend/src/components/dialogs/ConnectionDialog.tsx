export function ConnectionDialog() {
  return (
    <dialog id="connection-dialog">
      <form id="connection-form">
        <div className="dialog-heading">
          <div>
            <div className="eyebrow">CONNECTION SETTINGS</div>
            <h2 id="form-title">새 연결</h2>
          </div>
          <button type="button" data-close="connection-dialog" aria-label="닫기">✕</button>
        </div>
        <input name="id" type="hidden" />
        <details id="k8s-settings">
          <summary>Kubernetes · kubectl port-forward</summary>
          <label className="check">
            <input name="k8sEnabled" type="checkbox" />
            Kubernetes 서비스로 연결
          </label>
          <div className="form-grid">
            <label>
              컨텍스트
              <input name="k8sContext" list="k8s-contexts" autoComplete="off" placeholder="kubeconfig 컨텍스트" />
            </label>
            <label>
              네임스페이스
              <input name="k8sNamespace" list="k8s-namespaces" autoComplete="off" />
            </label>
            <label>
              서비스
              <input name="k8sService" list="k8s-services" autoComplete="off" placeholder="DB 서비스 이름" />
            </label>
          </div>
          <datalist id="k8s-contexts"></datalist>
          <datalist id="k8s-namespaces"></datalist>
          <datalist id="k8s-services"></datalist>
          <small>선택한 컨텍스트를 고정해 사용하며, 터미널의 현재 컨텍스트가 바뀌어도 따라가지 않습니다. 서비스를 고르면 서비스 포트와 DB 엔진이 채워집니다. 내 PC 쪽 포트는 연결할 때마다 자동으로 잡으므로 정할 필요가 없습니다. 클러스터 로그인은 터미널의 kubectl 설정을 그대로 씁니다.</small>
          <p id="k8s-status" className="error" role="status" aria-live="polite"></p>
        </details>
        <div className="form-grid">
          <label>
            연결 이름
            <input name="name" required placeholder="서비스 개발 DB" />
          </label>
          <label>
            환경
            <select name="environment">
              <option value="development">개발</option>
              <option value="staging">스테이징</option>
              <option value="production">운영</option>
            </select>
          </label>
          <label>
            회사
            <input name="company" placeholder="회사 이름" />
          </label>
          <label>
            프로젝트
            <input name="project" placeholder="프로젝트 이름" />
          </label>
          <label>
            DB 엔진
            <select name="engine">
              <option value="mariadb">MariaDB</option>
              <option value="postgres">PostgreSQL</option>
            </select>
          </label>
          <label>
            <span id="port-label">포트</span>
            <input name="port" type="number" min="1" max="65535" defaultValue="3306" required />
          </label>
          <label>
            DB 호스트
            <input name="host" required placeholder="localhost" />
          </label>
          <label>
            <span id="database-label">기본 데이터베이스 (선택)</span>
            <input name="database" />
            <small id="database-help"></small>
          </label>
          <label>
            사용자
            <input name="user" required autoComplete="off" />
          </label>
          <label>
            비밀번호
            <input name="password" type="password" autoComplete="new-password" placeholder="수정 시 비워두면 기존 값 유지" />
          </label>
        </div>
        <label className="check">
          <input name="savePassword" type="checkbox" />
          비밀번호를 시스템 Keychain에 저장
        </label>
        <p id="knowledge-lookup-setting" className="panel-description" hidden>
          {"참조 & 개인노트 대화의 읽기 조회를 이 DB에서 항상 허용하고 있습니다. "}
          <button id="revoke-knowledge-lookup" type="button" className="quiet">허용 해제</button>
        </p>
        <label className="check write-option">
          <input name="allowWrites" type="checkbox" />
          이 연결에서 검토 후 데이터 변경 허용
        </label>
        <div className="form-grid">
          <label>
            TLS
            <select name="tls">
              <option value="disable">사용 안 함</option>
              <option value="verify">인증서 검증</option>
            </select>
          </label>
          <label>
            CA 인증서 파일 경로
            <input name="caFile" placeholder="/path/to/ca.pem" />
          </label>
        </div>
        <details>
          <summary>SSH 터널 · 키 또는 ssh-agent</summary>
          <label className="check">
            <input name="sshEnabled" type="checkbox" />
            SSH 터널 사용
          </label>
          <div className="form-grid">
            <label>
              SSH 호스트
              <input name="sshHost" />
            </label>
            <label>
              SSH 포트
              <input name="sshPort" type="number" min="1" max="65535" defaultValue="22" />
            </label>
            <label>
              SSH 사용자
              <input name="sshUser" />
            </label>
            <label>
              키 파일 경로 (선택)
              <input name="sshKeyFile" placeholder="비워두면 ssh-agent 사용" />
            </label>
          </div>
          <small>시스템 known_hosts와 ssh-agent를 사용합니다.</small>
        </details>
        <label>
          조회할 데이터베이스/스키마 · 직접 입력 (줄바꿈 구분)
          <textarea name="allowedSchemas" rows={2} placeholder="비워두면 MariaDB: 선택한 DB / PostgreSQL: public" />
        </label>
        <small>MariaDB는 데이터베이스 이름, PostgreSQL은 스키마 이름을 입력합니다. MariaDB는 비워 두고 저장한 뒤 탐색기에서 DB 목록을 불러와 선택할 수 있습니다. 선택한 범위만 조회합니다.</small>
        <details>
          <summary>참조 문서 범위</summary>
          <label>
            원본 폴더
            <input name="sourceRoot" placeholder="/path/to/documents" />
          </label>
          <button type="button" id="suggest-davinci" className="quiet">DAVinCI 문서 경로 채우기</button>
          <label>
            하위 경로 (한 줄에 하나)
            <textarea name="sourcePaths" rows={3} placeholder="050_데이터 설계" />
          </label>
          <small>연결마다 별도로 설정합니다. 원본은 읽기 전용입니다.</small>
        </details>
        <p id="form-test-status" role="status" aria-live="polite"></p>
        <p id="form-error" className="error" role="alert"></p>
        <div className="dialog-actions">
          <button id="test-connection" type="button">연결 테스트</button>
          <button id="delete-connection" type="button" className="danger">연결 삭제</button>
          <button type="button" data-close="connection-dialog">취소</button>
          <button className="primary" type="submit">연결 저장</button>
        </div>
      </form>
    </dialog>
  );
}
