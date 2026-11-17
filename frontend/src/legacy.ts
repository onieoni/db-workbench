// Modules shared with the current page, which loads them as plain scripts. Until the cutover (plan step 9) the React
// page hosts them on the same elements instead of keeping a second copy. They have no type declarations.
// worksheets.js, editor-completion.js, editor-highlight.js, conversation.js and diagnostics.js set window globals;
// result-grid.js exports through CommonJS.
import '../../dbworkbench/static/worksheets.js';
import '../../dbworkbench/static/editor-completion.js';
import '../../dbworkbench/static/editor-highlight.js';
import '../../dbworkbench/static/diagnostics.js';
import '../../dbworkbench/static/conversation.js';
// @ts-ignore TS7016
import resultGrid from '../../dbworkbench/static/result-grid.js';
// @ts-ignore TS7016
import erDiagram from '../../dbworkbench/static/er-diagram.js';
import type {Statement} from './sqlCompletion';
import type {ResultTab, Table} from './store';

export interface Sheets {
  load(connectionId: string, saved: unknown): void;
  add(title: string, text: string): boolean;
  insertBlock(text: string): void;
  changed(): void;
  answerAfter(text: string, question: string, end: number): Statement | null;
  writeBack(tabId: string, question: string, near: number, sql: string, label: string): {found: boolean; tab: string} | null;
  detach(): void;
  title(): string;
  activeId(): string;
}

export interface Completion {
  close(): void;
  readonly composing: boolean;
  setIndex(index: unknown): void;
}

export interface Highlight {
  refresh(): void;
  setKeywords(list: string[]): void;
}

export interface Conversation {
  show(mode: string): void;
  home(focus?: boolean): void;
  presentExport(input: string, tabId: string | null, error: string | null): void;
  readonly context: {contextRequestId: string | null; viewContext: unknown; resultTabId?: string | null};
  follow(value: unknown): void;
  received(response: unknown): void;
  update(detail: unknown, resultTabs: ResultTab[], active: ResultTab | undefined): void;
  begin(input: string, payload: unknown, side: boolean): void;
  end(): void;
  fail(input: string, error: string): void;
  reset(): void;
  setBlocked(value: boolean): void;
}

export interface GridOptions {
  sort: ((column: number) => void) | null;
  filterValue: ((column: number, value: unknown, exclude: boolean) => void) | null;
  references: ((row: unknown[]) => [string, () => void][]) | null;
  record: ((row: number) => void) | null;
  canEdit: () => boolean;
  blocked: () => boolean;
  notice: (text: string, error?: boolean) => void;
  preview: (tab: ResultTab, save?: boolean) => void;
}

declare global {
  interface Window {
    Worksheets: {attach(options: {input: HTMLTextAreaElement; strip: HTMLElement; save: (id: string, body: unknown) => Promise<unknown>; notice: (text: string, error?: boolean) => void; engine: () => string}): Sheets};
    EditorCompletion: {attach(editor: HTMLTextAreaElement, popup: HTMLElement, list: HTMLElement): Completion};
    EditorHighlight: {attach(editor: HTMLTextAreaElement, layer: HTMLElement, engine: () => string): Highlight};
    RequestDiagnostics: {render(value: unknown): HTMLElement | null};
    ConversationPanel: {attach(options: {onNew: () => void; onResult: (id: string) => void; onLayout: () => void; onShow: (mode: string) => void}): Conversation};
  }
  interface HTMLElement {
    // Set on the result container by the result grid.
    gridUpdate?: (() => void) | null;
    gridFinish?: (() => void) | null;
    gridSelect?: (row: number, column: number) => void;
  }
}

export interface ErModel {tooMany?: number; limit?: number; nodes: unknown[]; edges: unknown[]; external?: number}
export interface ErView {zoomIn(): void; zoomOut(): void; fit(): void}

export const ErDiagram = erDiagram as {
  layout(tables: Table[], options: {focus?: string | null; hops: number}): ErModel;
  mount(container: HTMLElement, model: ErModel, handlers: {onOpen?: (key: string) => void; onSelect?: (key: string) => void}): ErView;
  svg(model: ErModel): string;
};

export const ResultGrid = resultGrid as {
  render(root: HTMLElement, result: unknown, tab: ResultTab, options: GridOptions): void;
  exportBlob(format: string, columns: string[], rows: unknown[][]): Blob;
  formatTSV(rows: unknown[][]): string;
};
