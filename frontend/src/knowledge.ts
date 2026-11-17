import {api} from './api';
import {refreshDetail, revokeKnowledgeLookup} from './connections';
import {editor, switchToQuery} from './query';
import {defaultProvider, get, NO_MODEL_HINT, noModel, notice} from './store';
// updates.js exports its Markdown parser through CommonJS and starts the updater only without a module system.
// @ts-ignore TS7016
import releaseNotes from '../../dbworkbench/static/updates.js';
import '../../dbworkbench/static/memory.js';
import '../../dbworkbench/static/documents.js';

// Knowledge threads (schema chat, AI interview questions, memory clarification) and the DB memory panel.

interface Part {text: string; bold?: boolean; code?: boolean; href?: string}
export type Block = {type: 'heading'; level: number; content: Part[]} | {type: 'p' | 'quote'; content: Part[]} | {type: 'pre'; text: string}
  | {type: 'ul' | 'ol'; items: Part[][]};
// Remote or AI text: a small Markdown subset as plain data, shown as text (never HTML).
export const parseMarkdown = (releaseNotes as {parseReleaseNotes(text: string): Block[]}).parseReleaseNotes;

interface Message {role: string; text: string; provider?: string; requestId?: string; conversationId?: string; kind?: string; lookupSql?: string; canAlways?: boolean}
interface Thread {
  el: HTMLElement; log: HTMLElement; status: HTMLElement; input: HTMLTextAreaElement; send: HTMLButtonElement; error: HTMLElement;
  busy: boolean; result: {table: string; tooMany?: boolean; columns: string[]; rows: unknown[][]} | null;
  ask(): void; decide(id: string, decision: string): void;
}

const threads = new Map<string, Thread>();

function make<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

// One conversation thread as an element; the memory panel places it inside its own cards, so it is built here,
// not by React. Asking and lookup decisions go through the knowledge chat; nothing queries data without approval.
export function knowledgeThread(requestId: string) {
  let t = threads.get(requestId);
  if (!t) {
    const el = make('section', undefined, 'knowledge-thread'), log = make('div', undefined, 'knowledge-log'), status = make('small', undefined, 'knowledge-permission');
    const form = make('form'), input = make('textarea'), send = make('button', '보내기', 'primary'), error = make('p', undefined, 'error');
    el.setAttribute('aria-label', '기억 확인 대화');
    log.setAttribute('role', 'log');
    log.setAttribute('aria-live', 'polite');
    input.rows = 2;
    input.maxLength = 10000;
    input.placeholder = '답변이나 추가 정보를 입력하세요';
    input.setAttribute('aria-label', '기억 확인 답변');
    send.type = 'submit';
    error.setAttribute('role', 'alert');
    form.append(input, send);
    el.append(status, log, form, error);
    const thread: Thread = {el, log, status, input, send, error, busy: false, result: null, ask: () => {}, decide: () => {}};
    t = thread;
    threads.set(requestId, thread);
    const run = async (path: string, body: Record<string, unknown>) => {
      const state = get();
      if (thread.busy || state.busy || state.loadingConnection) return;
      thread.busy = true;
      thread.error.textContent = '';
      paintThread(requestId);
      const cid = state.active!;
      try {
        const response = await api<{lookupResult?: Thread['result']}>('/connections/' + encodeURIComponent(cid) + path, {...body, provider: defaultProvider(get())});
        thread.result = response.lookupResult || null;
        if (cid === get().active) await refreshDetail();
      } catch (err) {
        thread.error.textContent = (err as Error).message;
        if (cid === get().active) await refreshDetail().catch(() => {});
      } finally {
        thread.busy = false;
        paintThread(requestId);
      }
    };
    thread.ask = () => {
      const question = input.value.trim();
      if (!question) return;
      input.value = '';
      run('/knowledge-chat', {contextRequestId: requestId, question});
    };
    thread.decide = (id, decision) => run('/knowledge-lookup', {requestId: id, decision});
    form.onsubmit = event => { event.preventDefault(); thread.ask(); };
    input.onkeydown = event => { if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && !event.isComposing) { event.preventDefault(); thread.ask(); } };
  }
  const focused = t.el.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
  paintThread(requestId);
  if (focused) queueMicrotask(() => focused.isConnected && focused.focus());
  return t.el;
}

const PROVIDERS: Record<string, string> = {codex: ' · Codex CLI', claude: ' · Claude Code CLI'};

function paintThread(requestId: string) {
  const t = threads.get(requestId), state = get();
  if (!t) return;
  const messages = (state.detail?.messages || []) as Message[], start = messages.findIndex(m => m.requestId === requestId);
  const conversationId = start < 0 ? null : messages[start].conversationId;
  const thread = start < 0 ? [] : messages.slice(start).filter(m => m.conversationId === conversationId);
  const permission = (state.detail?.knowledgeLookup || {}) as {always?: boolean; canAlways?: boolean};
  const off = noModel(state);
  t.status.replaceChildren(document.createTextNode(off ? NO_MODEL_HINT : permission.always ? '이 DB의 읽기 조회 자동 허용 중 (대화당 3회) '
    : permission.canAlways ? 'AI가 조회를 제안하면 허용 여부를 묻습니다.' : '운영 DB · 조회할 때마다 확인합니다.'));
  if (permission.always) {
    const revoke = make('button', '허용 해제', 'quiet');
    revoke.type = 'button';
    revoke.onclick = () => revokeKnowledgeLookup();
    t.status.append(revoke);
  }
  t.log.replaceChildren();
  thread.forEach((m, i) => {
    const item = make('div', undefined, 'knowledge-message ' + (m.role === 'user' ? 'from-user' : 'from-ai'));
    item.append(make('small', m.role === 'user' ? '나' : 'AI' + (PROVIDERS[m.provider || ''] || '')), make('p', m.text, 'memory-body'));
    if (m.kind === 'lookup-request') {
      item.append(make('pre', m.lookupSql, 'knowledge-sql'));
      if (i === thread.length - 1) {
        const choices = make('div', undefined, 'memory-actions');
        for (const [label, decision] of [['이번만 허용', 'once'], ...(m.canAlways ? [['이 DB에서 항상 허용', 'always']] : []), ['거절', 'deny']]) {
          const button = make('button', label, decision === 'deny' ? 'quiet' : 'primary');
          button.type = 'button';
          button.disabled = t.busy;
          button.onclick = () => t.decide(m.requestId!, decision);
          choices.append(button);
        }
        item.append(choices);
      }
    }
    t.log.append(item);
  });
  if (t.result) {
    const r = t.result, box = make('details', undefined, 'knowledge-result');
    box.open = true;
    box.append(make('summary', '조회 결과 · ' + r.table + ' · ' + (r.tooMany ? '10행 초과' : r.rows.length + '행')));
    const table = make('table'), head = make('tr');
    r.columns.forEach(c => head.append(make('th', c)));
    table.append(head);
    for (const row of r.rows) {
      const tr = make('tr');
      row.forEach(v => tr.append(make('td', v === null ? 'NULL' : String(v))));
      table.append(tr);
    }
    box.append(table);
    t.log.append(box);
  }
  if (t.busy) t.log.append(make('small', 'AI 응답을 기다리는 중…', 'muted'));
  t.input.disabled = t.busy || off;
  t.send.disabled = t.busy || off;
}

// Threads follow the latest messages and permissions.
export function paintThreads() {
  for (const id of threads.keys()) paintThread(id);
}

interface MemoryPanel {
  refresh(): void;
  update(connection: unknown, memory: unknown, tables: unknown): void;
  renderRequest(requestId: string, element: HTMLElement): void;
  clear(): void;
}

declare global {
  interface Window {
    MemoryPanel: {attach(options: Record<string, unknown>): MemoryPanel};
    DocumentsPanel: {attach(options: Record<string, unknown>): {update(detail: unknown): void}};
  }
}

let documentsPanel: {update(detail: unknown): void} | null = null;

// Shared schema documents (Markdown import and review), drawn by documents.js on the knowledge tab.
export function attachDocuments() {
  documentsPanel = window.DocumentsPanel.attach({api, onNotice: notice, isBlocked: () => get().busy || get().loadingConnection});
}

export const updateDocuments = () => documentsPanel?.update(get().detail);

let memoryPanel: MemoryPanel | null = null;

// Approval cards for DB memories; attached once next to the conversation panel.
export function attachMemory() {
  memoryPanel = window.MemoryPanel.attach({
    api,
    onNotice: notice,
    thread: (requestId: string) => knowledgeThread(requestId),
    threadOpened: () => refreshDetail(),
    // A clarification continues in the right-hand conversation.
    onClarify: async (requestId: string) => {
      const cid = get().active, revision = get().detail?.connection.revision;
      await refreshDetail();
      if (cid !== get().active || revision !== get().detail?.connection.revision) return;
      switchToQuery();
      editor.conversation.follow({contextRequestId: requestId, viewContext: null});
      notice('오른쪽 대화에서 확인 질문에 답해주세요. 답변으로 정리된 기억은 다시 승인한 뒤 사용합니다.');
      renderMemoryRequests();
    },
    isBlocked: () => get().busy || get().loadingConnection,
    // The panel refreshes its own snapshot; it is kept on the detail without redrawing anything.
    onSnapshot: (cid: string, snapshot: unknown) => { const detail = get().detail; if (detail?.connection.id === cid) detail.memory = snapshot; },
  });
  // The browser tests reach it by name, as on the previous page where it was a global (test seam only).
  Object.assign(window, {memoryPanel});
}

export function updateMemory() {
  const detail = get().detail;
  memoryPanel?.update(detail?.connection, detail?.memory, detail?.schema?.tables);
}

// Conversation messages mark where a request's memory cards go.
export function renderMemoryRequests() {
  document.querySelectorAll<HTMLElement>('[data-memory-request]').forEach(el => memoryPanel?.renderRequest(el.dataset.memoryRequest!, el));
}
