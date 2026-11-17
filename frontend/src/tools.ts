import {api} from './api';
import {route, useTableConnection} from './connections';
import {showPreview} from './query';
import {get, notice, runBusy, set, type Connection, type Schema, type Table} from './store';

// Explorer schema tools. Import, restore and structure changes end in the ordinary write preview; nothing is written
// before 확인하고 적용.

export function showEr(connection: Connection, schema: Schema, {scope, focus = null}: {scope: string; focus?: string | null}) {
  set({er: {connection, schema, scope, focus}});
}

export function showCompare(connectionId: string, scope: string) {
  set({compare: {connectionId, scope}});
}

// Backup/restore run the vendor dump tools on this PC; the password is asked each time and only sent for this job.
export async function startDump(connectionId: string, scope: string, restore: boolean) {
  if (!await useTableConnection(connectionId)) return;
  set({dump: {connectionId, scope, restore}});
}

export async function editStructure(connectionId: string, table: Table) {
  if (!await useTableConnection(connectionId)) return;
  const detail = get().detail!, current = (detail.schema.tables || []).find(x => x.schema === table.schema && x.name === table.name) || table;
  set({structure: {engine: detail.connection.engine, table: current, nonce: Date.now()}});
}

// Import: the file becomes one literal INSERT (header = column names, ≤100 rows) shown in the ordinary change
// preview; nothing is written until 확인하고 적용.
let importTarget: {connectionId: string; table: Table} | null = null;

export async function startImport(connectionId: string, table: Table) {
  if (!await useTableConnection(connectionId)) return;
  if (!get().detail!.connection.allowWrites) { notice('연결 설정에서 데이터 변경을 허용해야 가져올 수 있습니다.', true); return; }
  importTarget = {connectionId, table};
  const picker = document.getElementById('import-file-input') as HTMLInputElement;
  picker.value = '';
  picker.click();
}

export function importFileChosen(picker: HTMLInputElement) {
  const file = picker.files?.[0], target = importTarget;
  importTarget = null;
  if (!file || !target) return;
  if (get().active !== target.connectionId) { notice('연결이 바뀌어 가져오지 않았습니다. 다시 선택하세요.', true); return; }
  if (file.size > 700 * 1024) { notice('가져올 파일은 700KB 이하여야 합니다. 한 번에 최대 100행까지 가져올 수 있습니다.', true); return; }
  const name = target.table.schema + '.' + target.table.name;
  return runBusy('import', file.name + '을 읽어 ' + name + ' 변경 미리보기를 만드는 중… 아직 DB에 쓰지 않습니다.', async () => {
    const data = await new Promise<string>((ok, fail) => {
      const reader = new FileReader();
      reader.onload = () => ok(String(reader.result).split(',')[1] || '');
      reader.onerror = () => fail(new Error('파일을 읽지 못했습니다.'));
      reader.readAsDataURL(file);
    });
    const preview = await api<{rowCount: number}>(route('/import-preview'), {schema: target.table.schema, table: target.table.name, filename: file.name, data});
    showPreview(preview);
    notice(name + '에 ' + preview.rowCount + '행을 추가하는 미리보기입니다. 아직 적용하지 않았습니다.');
  });
}

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '');

export function saveFile(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob), link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Backup streams the dump file; restore uploads the file and shows a preview of what it will run.
export function runDump(job: {connectionId: string; scope: string; restore: boolean}, password: string, file: File | undefined) {
  return runBusy('dump', job.restore ? file!.name + '을 올리고 내용을 확인하는 중… 아직 DB에 쓰지 않습니다.' : job.scope + ' 덤프를 만드는 중…', async () => {
    if (job.restore) {
      const upload = await fetch('/api' + route('/restore-upload') + '?schema=' + encodeURIComponent(job.scope) + '&name=' + encodeURIComponent(file!.name),
        {method: 'POST', headers: {'X-DB-Workbench': '1', 'Content-Type': 'application/octet-stream'}, body: file});
      const body = await upload.json().catch(() => ({}));
      if (!upload.ok) throw new Error(body.error || '덤프 파일을 올리지 못했습니다.');
      showPreview(await api(route('/restore-preview'), {upload: body.upload, password}));
      notice(job.scope + ' 복원 미리보기입니다. 아직 적용하지 않았습니다.');
      return;
    }
    const response = await fetch('/api' + route('/dump-stream'), {method: 'POST', headers: {'X-DB-Workbench': '1', 'Content-Type': 'application/json'},
      body: JSON.stringify({schema: job.scope, password})});
    if (!response.ok) {
      let text = '덤프를 시작하지 못했습니다.';
      try { text = (await response.json()).error || text; } catch { /* keep the generic message */ }
      throw new Error(text);
    }
    let blob: Blob;
    try { blob = await response.blob(); } catch { throw new Error('덤프가 중간에 실패해 파일을 저장하지 않았습니다. 원인은 실행 기록에서 확인하세요.'); }
    const c = get().detail!.connection;
    saveFile(blob, (c.name + '-' + job.scope).replace(/[^\w.-]+/g, '_') + '-' + stamp() + (c.engine === 'postgres' ? '.dump' : '.sql'));
    notice(job.scope + ' 덤프를 저장했습니다 (' + blob.size.toLocaleString() + ' bytes).');
  });
}

export {stamp};
