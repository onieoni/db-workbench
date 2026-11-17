import {useState, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type ReactNode} from 'react';
import {connectionAction, copyText, loadExplorer, openConnectionForm, openScopes, reorderConnections, selectConnection, showDdl, type ConnectionAction} from '../connections';
import {analysisOf, openAnalysisDocument, openInterview} from '../analysis';
import {browseExplorerTable, countTableRows, fillTableSql} from '../query';
import {editStructure, showCompare, showEr, startDump, startImport} from '../tools';
import {SqlCompletion} from '../sqlCompletion';
import {blocked, engineName, get, set, useStore, type Connection, type Detail, type MenuItem, type Schema, type Table} from '../store';
import {Button} from './ui';

// Explorer: two fixed groups (Kubernetes first), each connection a tree of DB/schema → Tables → table → columns,
// keys and indexes. Expanding a connection makes it the query target; folding never switches.

export function openMenu(x: number, y: number, items: MenuItem[]) {
  set({menu: {x, y, items}});
}

// Right click, the context-menu key and Shift+F10 open the same menu.
function menuHandlers(items: () => MenuItem[]) {
  return {
    onContextMenu: (event: MouseEvent) => {
      event.preventDefault();
      openMenu(event.clientX, event.clientY, items());
    },
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      event.preventDefault();
      const box = event.currentTarget.getBoundingClientRect();
      openMenu(box.left + 20, box.bottom, items());
    },
  };
}

const ICONS: Record<string, ReactNode> = {
  'tables-branch': '▤',
  'schema-branch': '◇',
};

const CONNECTION_ICONS: Record<string, ReactNode> = {
  connect: <path d="M9 7V4m6 3V4M7 7h10v4a5 5 0 0 1-10 0zM12 16v4" />,
  disconnect: <path d="M9 7V4m6 3V4M7 7h10v4a5 5 0 0 1-10 0zM12 16v4M4 4l16 16" />,
  refresh: <path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7" />,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M12 3v3m0 12v3M3 12h3m12 0h3M5.6 5.6l2.1 2.1m8.6 8.6 2.1 2.1M5.6 18.4l2.1-2.1m8.6-8.6 2.1-2.1" /></>,
};

interface BranchProps {
  connectionId: string;
  branchKey: string;
  kind: string;
  label: string;
  count?: number;
  // Open whatever was saved (used while filtering).
  forceOpen?: boolean;
  // Open state before the user has toggled it.
  defaultOpen?: boolean;
  summary?: HTMLAttributes<HTMLElement> & {draggable?: boolean; title?: string};
  summaryExtra?: ReactNode;
  // Runs after a click opened or folded the branch.
  onToggle?: (open: boolean) => void;
  details?: HTMLAttributes<HTMLDetailsElement> & Record<`data-${string}`, string | undefined>;
  children?: ReactNode;
}

// A <details> branch whose open state is remembered per connection; while filtering, clicks fold it only until
// the filter changes.
function Branch({connectionId, branchKey, kind, label, count, forceOpen, defaultOpen, summary, summaryExtra, onToggle, details, children}: BranchProps) {
  const key = connectionId + ':' + branchKey;
  const filtering = useStore(state => state.schemaFilter.trim() !== '');
  const saved = useStore(state => state.expanded[key]);
  const toggled = useStore(state => state.filterToggles[key]);
  const base = Boolean(forceOpen) || (saved ?? defaultOpen ?? branchKey.startsWith('database:'));
  const open = filtering && toggled !== undefined ? toggled : base;
  const toggle = (event: MouseEvent<HTMLElement>) => {
    event.preventDefault();
    const next = !open;
    if (filtering) set(state => ({filterToggles: {...state.filterToggles, [key]: next}}));
    else set(state => ({expanded: {...state.expanded, [key]: next}}));
    onToggle?.(next);
  };
  const {className, ...detailsRest} = details || {};
  return (
    <details className={'tree-branch ' + kind + (className ? ' ' + className : '')} data-branch={branchKey} open={open} {...detailsRest}>
      <summary {...summary} onClick={toggle}>
        <span className="tree-icon">{ICONS[kind] || '▱'}</span>
        <span className="tree-label">{label}</span>
        {count !== undefined && <span className="tree-count">{count}</span>}
        {summaryExtra}
      </summary>
      {children}
    </details>
  );
}

function ConnectionTools({connection, active}: {connection: Connection; active: boolean}) {
  const actions: [ConnectionAction, string][] = [[active ? 'disconnect' : 'connect', active ? '연결 해제' : '연결 (조회 대상으로)'], ['refresh', '테이블 목록 새로고침'], ['settings', '연결 설정']];
  return (
    <span className="connection-tools">
      {actions.map(([action, label]) => (
        <button key={action} type="button" className={'connection-tool connection-' + action} title={label} aria-label={connection.name + ' ' + label}
          onClick={event => { event.preventDefault(); event.stopPropagation(); connectionAction(connection, action); }}>
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{CONNECTION_ICONS[action]}</svg>
        </button>
      ))}
    </span>
  );
}

const pairs = (list: [string, string][]) => list.map(([a, b]) => a + ' → ' + b).join(', ');

function PartLine({text, detail, title}: {text: string; detail?: string; title?: string}) {
  return <div className="column" title={title || text}><span>{text}</span><span>{detail || ''}</span></div>;
}

// A table opens into folders like a DB tool: columns (open by default), keys and indexes.
function TableParts({connection, table}: {connection: Connection; table: Table}) {
  const info = SqlCompletion.tableInfo(table, []), pk = table.primaryKey || [];
  const detail = useStore(state => state.active === connection.id ? state.detail : null);
  const busyKey = useStore(state => state.busyKey);
  const id = table.schema + '.' + table.name;
  const folder = (label: string, part: string, items: ReactNode[], open = false) => (
    <Branch connectionId={connection.id} branchKey={'table-' + part + ':' + id} kind="table-part-branch" label={label} count={items.length} defaultOpen={open}>{items}</Branch>
  );
  return (
    <>
      {folder('columns', 'columns', (table.columns || []).map(column => {
        const key = pk.includes(column.name);
        return <PartLine key={column.name} text={(key ? '⚿ ' : '· ') + column.name} detail={column.type}
          title={column.name + ' · ' + column.type + (key ? ' · PRIMARY KEY' : '') + (column.nullable ? '' : ' · NOT NULL')} />;
      }), true)}
      {folder('keys', 'keys', [
        ...(pk.length ? [<PartLine key="primary" text="⚿ PRIMARY" detail={pk.join(', ')} title={'기본키 · ' + pk.join(', ')} />] : []),
        ...info.foreignKeys.map(fk => <PartLine key={fk.target + pairs(fk.pairs)} text={'↗ ' + fk.target} detail={pairs(fk.pairs)} title={'FK → ' + fk.target + ' · ' + pairs(fk.pairs)} />),
      ])}
      {folder('indexes', 'indexes', info.indexes.map(index => (
        <PartLine key={index.name} text={(index.primary ? '⚿ ' : index.unique ? '◆ ' : '· ') + index.name}
          detail={index.columns.join(', ') || (index.unique ? 'UNIQUE' : '')}
          title={index.name + (index.primary ? ' · 기본키' : index.unique ? ' · 고유' : '') + ' · ' + (index.definition || index.columns.join(', '))} />
      )))}
      {detail && <AiNotes detail={detail} table={table} busyKey={busyKey} folder={folder} />}
    </>
  );
}

// For the query target: the table's analysis summary, approved DB memories and the AI questions with their answers.
function AiNotes({detail, table, busyKey, folder}: {detail: Detail; table: Table; busyKey: string | null; folder: (label: string, part: string, items: ReactNode[]) => ReactNode}) {
  const analysis = analysisOf(detail), same = (x: {schema: string; name: string}) => x.schema === table.schema && x.name === table.name;
  const note = (key: string, label: string, text: string, extra: string, title: string, onClick?: () => void) => {
    const content = <><small>{label}</small><span>{text}</span>{extra && <span className="ai-note-extra">{extra}</span>}</>;
    return onClick ? <button key={key} type="button" className="ai-note" title={title} onClick={onClick}>{busyKey === key ? '처리 중…' : content}</button>
      : <div key={key} className="ai-note" title={title}>{content}</div>;
  };
  const notes: ReactNode[] = [];
  const file = analysis.scopes.find(x => x.name === table.schema && !x.stale)?.files.find(f => f.table === table.name);
  if (file) notes.push(note('document:' + file.id, '✦ AI 요약', file.summary || '분석 문서 보기', '', '클릭: 분석 문서 열기', () => openAnalysisDocument(file, 'document:' + file.id)));
  for (const m of ((detail.memory as {memories?: {id: string; title: string; disabled?: boolean; needsReview?: boolean; tables?: {schema: string; name: string}[]}[]})?.memories || [])) {
    if (!m.disabled && !m.needsReview && (m.tables || []).some(same)) notes.push(note('memory:' + m.id, '✔ 승인한 기억', m.title, '', '승인한 DB 기억 · 다음 조회에 사용합니다'));
  }
  for (const q of analysis.interviews || []) {
    if (q.scope !== table.schema || q.table !== table.name || q.skipped) continue;
    notes.push(note('interview:' + q.id, q.answered ? '✎ 답변함 · 기억 승인 전' : '? 확인 필요', q.question, q.answered ? '답: ' + q.answers[q.answers.length - 1] : '',
      q.question + (q.answered ? '\n답: ' + q.answers.join('\n답: ') : '') + '\n클릭: 확인 대화 열기', () => openInterview(q, 'interview:' + q.id)));
  }
  return notes.length ? <>{folder('AI 분석', 'ai', notes)}</> : null;
}

function TableEntry({connection, table, schema}: {connection: Connection; table: Table; schema: Schema}) {
  const key = connection.id + ':columns:' + table.schema + '.' + table.name;
  const open = useStore(state => state.expanded[key] === true);
  const selected = useStore(state => connection.id === state.active && state.selectedTable?.schema === table.schema && state.selectedTable?.name === table.name);
  const busyKey = 'table:' + connection.id + ':' + table.schema + '.' + table.name;
  const working = useStore(state => state.busyKey === busyKey);
  const name = table.schema + '.' + table.name;
  const browse = () => browseExplorerTable(connection.id, table, busyKey);
  const items = (): MenuItem[] => {
    const sql = SqlCompletion.tableSql(connection.engine, table);
    const templates = ([['SELECT', sql.select], ['INSERT', sql.insert], ['UPDATE', sql.update], ['DELETE', sql.delete]] as [string, string | undefined][])
      .filter(([, text]) => text).map(([kind, text]) => ({label: kind + ' 문 만들기', run: () => fillTableSql(connection.id, kind, text!)}));
    return [
      {label: '처음 500행 조회', run: browse},
      {label: '속성 보기', run: () => set({tableProperties: {connection, table, schema}})},
      {label: '행 수 조회', run: () => countTableRows(connection.id, table, sql.count)},
      {label: '이름 복사', run: () => copyText(table.name, '테이블 이름')},
      {label: '전체 이름 복사', run: () => copyText(sql.qualified, '전체 이름')},
      ...templates,
      ...(connection.allowWrites ? [
        {label: 'CSV / XLSX 가져오기…', run: () => startImport(connection.id, table)},
        {label: '구조 편집…', run: () => editStructure(connection.id, table)},
      ] : []),
      {label: 'ER 다이어그램 (주변 테이블)', run: () => showEr(connection, schema, {scope: table.schema, focus: table.schema + '.' + table.name})},
      {label: 'DDL 보기 · 복사', run: () => showDdl(connection.id, table)},
    ];
  };
  const menu = menuHandlers(items);
  return (
    <div className="table-entry">
      <div className="table-row" onContextMenu={menu.onContextMenu}>
        <button className="column-toggle" aria-label={name + ' 컬럼 펼치기/접기'} aria-expanded={open}
          onClick={() => set(state => ({expanded: {...state.expanded, [key]: !open}}))}>{open ? '⌄' : '›'}</button>
        <button className={'table-select' + (selected ? ' active' : '')} data-connection={connection.id} data-schema={table.schema} data-table={table.name}
          title={name + ' · 처음 500행 조회 · 우클릭: 행 수·이름 복사·SQL 만들기·DDL'} aria-label={name + ' 조회'} aria-pressed={selected} disabled={working}
          onClick={browse} onKeyDown={menu.onKeyDown}>
          {working ? '처리 중…' : <><span className="tree-icon">▦</span><span className="tree-label">{table.name}</span></>}
        </button>
      </div>
      <div className="table-columns" hidden={!open}><TableParts connection={connection} table={table} /></div>
    </div>
  );
}

function SchemaTree({connection, schema, filter}: {connection: Connection; schema: Schema; filter: string}) {
  const postgres = connection.engine === 'postgres';
  const all = (schema.tables || []).filter(t => connection.allowedSchemas.includes(t.schema));
  const tables = all.filter(t => (t.schema + '.' + t.name).toLowerCase().includes(filter));
  const scopes = connection.allowedSchemas.map(scope => {
    const scoped = tables.filter(t => t.schema === scope);
    if (filter && !scoped.length) return null;
    return (
      <Branch key={scope} connectionId={connection.id} branchKey={'scope:' + scope} kind={postgres ? 'schema-branch' : 'database-branch'} label={scope} forceOpen={!!filter}
        details={{'data-scope': scope}} summary={menuHandlers(() => [
          {label: 'ER 다이어그램 (스키마 전체)', run: () => showEr(connection, schema, {scope})},
          {label: '스키마 비교…', run: () => showCompare(connection.id, scope)},
          {label: '덤프 백업…', run: () => startDump(connection.id, scope, false)},
          ...(connection.allowWrites ? [{label: '덤프로 복원…', run: () => startDump(connection.id, scope, true)}] : []),
        ])}>
        <Branch connectionId={connection.id} branchKey={'tables:' + scope} kind="tables-branch" label="Tables" count={scoped.length} forceOpen={!!filter}>
          {!scoped.length && <div className="tree-empty">{schema.collectedAt ? '테이블이 없습니다.' : '↻ 버튼으로 테이블을 불러오세요.'}</div>}
          {scoped.map(table => <TableEntry key={table.name} connection={connection} table={table} schema={schema} />)}
        </Branch>
      </Branch>
    );
  });
  return (
    <>
      {postgres
        ? <Branch connectionId={connection.id} branchKey={'database:' + connection.database} kind="database-branch" label={connection.database} forceOpen={!!filter}>{scopes}</Branch>
        : scopes}
      {filter && !tables.length && <div className="tree-empty">일치하는 테이블이 없습니다.</div>}
    </>
  );
}

const viaK8s = (c: Connection) => !!c.k8s?.enabled;

function ConnectionBranch({connection: c, ordered, folded, filter}: {connection: Connection; ordered: Connection[]; folded: boolean; filter: string}) {
  const active = useStore(state => state.active === c.id);
  const cached = useStore(state => state.explorerCache[c.id]);
  const loading = useStore(state => c.id in state.explorerLoads);
  const error = useStore(state => state.explorerErrors[c.id]);
  const [drop, setDrop] = useState<'before' | 'after'>();
  const ids = ordered.map(x => x.id);
  const items = (): MenuItem[] => [
    active ? {label: '연결 해제', run: () => connectionAction(c, 'disconnect')} : {label: '연결 (조회 대상으로)', run: () => connectionAction(c, 'connect')},
    {label: '테이블 목록 새로고침', run: () => connectionAction(c, 'refresh')},
    ...(active ? [{label: c.engine === 'postgres' ? '스키마 선택…' : 'DB 선택…', run: openScopes}] : []),
    {label: '연결 설정', run: () => connectionAction(c, 'settings')},
    {label: '연결 복제', run: () => connectionAction(c, 'duplicate')},
  ];
  const menu = menuHandlers(items);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    menu.onKeyDown(event);
    if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const i = ids.indexOf(c.id), j = i + (event.key === 'ArrowUp' ? -1 : 1);
    if (j < 0 || j >= ids.length) return;
    const next = ids.filter(x => x !== c.id);
    next.splice(j, 0, c.id);
    reorderConnections(next, c.id);
  };
  // Expanding makes it the query target (a running request keeps its target); otherwise only its tree loads.
  const onToggle = (open: boolean) => {
    if (!open) return;
    const state = get();
    if (c.id !== state.active && !blocked(state)) selectConnection(c.id);
    else if (!state.explorerCache[c.id]) loadExplorer(c.id);
  };
  const title = c.name + ' · ' + engineName(c.engine) + ' · ' + (c.company || '개인') + ' / ' + (c.project || '기본 프로젝트')
    + (viaK8s(c) ? ' · k8s ' + c.k8s!.context + ' / ' + c.k8s!.namespace : '') + ' · 드래그 또는 Alt+↑/↓로 순서 변경';
  let body: ReactNode;
  if (loading) body = <div className="tree-empty">테이블 정보를 불러오는 중…</div>;
  else if (!cached) body = (
    <div className="tree-empty">
      <p>{error || '펼치면 스키마·테이블을 불러옵니다.'}</p>
      {error !== undefined && <Button variant="quiet" onClick={() => loadExplorer(c.id)}>다시 불러오기</Button>}
    </div>
  );
  else if (!c.allowedSchemas.length) body = (
    <div className="scope-onboarding">
      <p>조회할 DB 또는 스키마를 선택하세요.</p>
      <Button variant="primary" id={active ? 'onboard-scopes' : undefined} onClick={async () => {
        if (blocked(get())) return;
        if (get().active !== c.id) await selectConnection(c.id);
        if (get().active === c.id) openScopes();
      }}>DB 목록 불러오기</Button>
    </div>
  );
  else body = <SchemaTree connection={c} schema={cached.schema} filter={filter} />;
  return (
    <Branch connectionId={c.id} branchKey="connection-root" kind="connection-branch" label={c.name} forceOpen={!!filter && !!cached} onToggle={onToggle}
      details={{
        className: active ? 'query-target' : undefined,
        hidden: folded,
        'data-connection': c.id,
        'data-drop': drop,
        onDragOver: event => {
          if (!event.dataTransfer.types.includes('application/x-dbw-connection')) return;
          event.preventDefault();
          const box = event.currentTarget.querySelector('summary')!.getBoundingClientRect();
          setDrop(event.clientY < box.top + box.height / 2 ? 'before' : 'after');
        },
        onDragLeave: () => setDrop(undefined),
        onDrop: event => {
          const id = event.dataTransfer.getData('application/x-dbw-connection'), place = drop;
          setDrop(undefined);
          if (!id || id === c.id) return;
          event.preventDefault();
          const next = ids.filter(x => x !== id);
          next.splice(next.indexOf(c.id) + (place === 'after' ? 1 : 0), 0, id);
          reorderConnections(next, id);
        },
      }}
      summary={{
        title,
        draggable: true,
        'aria-keyshortcuts': 'Alt+ArrowUp Alt+ArrowDown',
        onDragStart: event => { event.dataTransfer.setData('application/x-dbw-connection', c.id); event.dataTransfer.effectAllowed = 'move'; },
        onContextMenu: menu.onContextMenu,
        onKeyDown,
      }}
      summaryExtra={<>
        <small className="connection-target-badge">{active ? '조회 대상' : c.engine === 'postgres' ? 'PG' : 'MY'}</small>
        <ConnectionTools connection={c} active={active} />
      </>}>
      {body}
    </Branch>
  );
}

export function Explorer() {
  const connections = useStore(state => state.connections);
  const collapsedGroups = useStore(state => state.collapsedGroups);
  const filter = useStore(state => state.schemaFilter.trim().toLowerCase());
  const ordered = [...connections.filter(viaK8s), ...connections.filter(c => !viaK8s(c))];
  // Group headers are siblings of the connection branches, so `#schema > .connection-branch` stays flat.
  return (
    <div id="schema">
      {(['k8s', 'direct'] as const).flatMap(group => {
        const k8s = group === 'k8s', folded = collapsedGroups.includes(group), items = ordered.filter(c => viaK8s(c) === k8s);
        const add = k8s ? 'Kubernetes 연결 추가' : '직접 연결 추가';
        return [
          <div key={group} className="explorer-group">
            <button type="button" aria-expanded={!folded}
              onClick={() => set(state => ({collapsedGroups: folded ? state.collapsedGroups.filter(g => g !== group) : [...state.collapsedGroups, group]}))}>
              {(folded ? '▸ ' : '▾ ') + (k8s ? 'Kubernetes' : '직접 연결') + ' · ' + items.length}
            </button>
            <button type="button" title={add} aria-label={add} onClick={() => openConnectionForm('new', null, k8s)}>+</button>
          </div>,
          ...(!items.length && !folded ? [<div key={group + '-empty'} className="tree-empty">{k8s ? '+를 눌러 클러스터의 DB 서비스를 고르세요.' : '+를 눌러 호스트와 포트로 연결하세요.'}</div>] : []),
          ...items.map(c => <ConnectionBranch key={c.id} connection={c} ordered={ordered} folded={folded} filter={filter} />),
        ];
      })}
    </div>
  );
}
