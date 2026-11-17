import {flushSync} from 'react-dom';
import {api} from './api';
import {openScopes, refreshDetail, route, screenHooks} from './connections';
import {knowledgeThread} from './knowledge';
import {blocked, defaultProvider, get, hasScopes, initialView, notice, runBusy, set, type AnalysisView, type Detail} from './store';

// 스키마 분석: automatic analysis of the selected scopes, its documents and runs, AI interview questions and schema
// conversations. Conversations use the knowledge chat — no data queries without approval; confirmed knowledge comes
// back as DB memory candidates.

export interface AnalysisFile {id: string; title: string; table?: string; summary?: string}
export interface AnalysisScope {name: string; at: string; provider: string; stale?: boolean; needsQualityUpdate?: boolean; files: AnalysisFile[]}
export interface Interview {id: string; scope: string; table: string; question: string; answered?: boolean; skipped?: boolean; answers: string[]}
export interface Analysis {
  scopes: AnalysisScope[];
  job: {state: string; phase?: string; total?: number; done?: number; current?: string[]; startedAt?: string; cancel?: boolean; error?: string};
  guidance?: {show?: boolean; needsScopes?: boolean; key?: string};
  interviews?: Interview[];
  runs?: {at: string; state: string; scopes: string[]; provider: string; tables?: number; error?: string}[];
}

export const EMPTY_ANALYSIS: Analysis = {scopes: [], job: {state: 'idle'}};
export const analysisOf = (detail: Detail | null) => (detail?.analysis as Analysis | undefined) || EMPTY_ANALYSIS;

const setAnalysis = (analysis: Analysis) => set(state => ({detail: state.detail && {...state.detail, analysis}}));
const revision = () => get().detail!.connection.revision;

// A newly opened connection starts the analysis tab from scratch: all its scopes checked, nothing open.
screenHooks.opened.push(detail => {
  set({analysisView: initialView(detail)});
  document.getElementById('schema-thread')?.replaceChildren();
});

const view = (changes: Partial<AnalysisView>) => set(state => ({analysisView: {...state.analysisView, ...changes}}));
export const setView = view;

function toAnalysisTab() {
  flushSync(() => set({tab: 'analysis'}));
}

export function openAnalysisDocument(file: AnalysisFile, key: string) {
  return runBusy(key, '분석 문서를 읽는 중…', async () => {
    const result = await api<{title: string; body: string}>(route('/analysis-document'), {id: file.id});
    toAnalysisTab();
    view({document: result, view: 'doc'});
    notice('분석 문서를 열었습니다. 확인한 업무 규칙은 오른쪽 분석 대화로 정리하세요.');
  });
}

// The thread's element (knowledge.ts) goes under the conversation list.
export function openSchemaThread(requestId: string) {
  toAnalysisTab();
  flushSync(() => view({thread: requestId}));
  const host = document.getElementById('schema-thread')!;
  host.replaceChildren(knowledgeThread(requestId));
  host.scrollIntoView({block: 'nearest', behavior: 'smooth'});
  host.querySelector('textarea')?.focus({preventScroll: true});
}

export function openInterview(question: Interview, key: string) {
  return runBusy(key, '업무 확인 대화를 여는 중…', async () => {
    const cid = get().active, rev = revision();
    const result = await api<{requestId: string}>('/connections/' + encodeURIComponent(cid!) + '/analysis-interview', {id: question.id, connectionRevision: rev});
    if (cid !== get().active) return;
    await refreshDetail();
    if (cid !== get().active || rev !== revision()) return;
    openSchemaThread(result.requestId);
    notice('질문에 답해주세요. 확인한 내용은 DB 기억 후보로 제안됩니다.');
  });
}

// Skipping hides an unimportant AI question (nothing is learned from it); 다시 표시 brings it back.
export function skipInterview(question: Interview, skip: boolean, key: string) {
  return runBusy(key, skip ? '질문을 건너뜁니다.' : '질문을 다시 표시합니다.', async () => {
    setAnalysis(await api<Analysis>(route('/analysis-interview-skip'), {id: question.id, skip, connectionRevision: revision()}));
  });
}

export function askSchemaQuestion(question: string, clear: () => void) {
  const state = get();
  if (!question || blocked(state) || !state.active) return;
  return runBusy('schema-question-send', '스키마 질문을 보내는 중… 데이터는 조회하지 않습니다.', async () => {
    const cid = get().active, result = await api<{requestId: string}>(route('/schema-chat'), {question, provider: defaultProvider(get())});
    clear();
    if (cid !== get().active) return;
    await refreshDetail();
    openSchemaThread(result.requestId);
    notice('스키마 대화를 시작했습니다. 확인한 내용은 DB 기억 후보로 제안됩니다.');
  });
}

export function startAnalysis() {
  return runBusy('start-analysis', '스키마 자동 분석을 시작합니다.', async () => {
    const scopes = get().analysisView.scopes.filter(s => get().detail!.connection.allowedSchemas.includes(s));
    if (!scopes.length) throw new Error('분석할 스키마를 선택하세요.');
    view({document: null});
    setAnalysis(await api<Analysis>(route('/analysis-start'), {scopes, provider: defaultProvider(get())}));
    notice('분석을 시작했습니다. 진행 상태는 스키마 분석 화면에서 확인할 수 있습니다.');
  });
}

export function cancelAnalysis() {
  return runBusy('cancel-analysis', '분석을 중지합니다.', async () => {
    setAnalysis(await api<Analysis>(route('/analysis-cancel'), {}));
    notice('분석을 중지합니다. 실행 중인 AI 응답도 바로 끝냅니다.');
  });
}

// While an analysis runs the screen asks for its status; a finished run reloads the detail (documents, tree notes).
export async function pollAnalysis(cid: string) {
  const analysis = await api<Analysis>('/connections/' + encodeURIComponent(cid) + '/analysis-status', {});
  if (cid !== get().active) return;
  setAnalysis(analysis);
  if (analysis.job.state === 'success') await refreshDetail();
}

// 분석 범위 선택 from the guidance line: without scopes it opens the scope window first.
export function reviewAnalysis() {
  if (blocked(get())) return;
  if (!hasScopes(get())) { openScopes(); return; }
  toAnalysisTab();
  document.getElementById('start-analysis')?.focus();
}

export function deferAnalysis() {
  return runBusy('defer-analysis', '분석 안내를 나중으로 미룹니다.', async () => {
    setAnalysis(await api<Analysis>(route('/analysis-defer'), {connectionRevision: revision(), key: analysisOf(get().detail).guidance?.key}));
    notice('필요할 때 탐색기의 자동 분석에서 시작할 수 있습니다.');
  });
}

export function exportSchemaDocument() {
  return runBusy('export-schema-doc', '정리 문서를 만드는 중…', async () => {
    const r = await api<{markdown: string; filename: string}>(route('/schema-document'), {});
    const url = URL.createObjectURL(new Blob([r.markdown], {type: 'text/markdown;charset=utf-8'})), link = document.createElement('a');
    link.href = url;
    link.download = r.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    notice('분석 문서와 승인한 DB 기억을 ' + r.filename + '로 저장했습니다.');
  });
}
