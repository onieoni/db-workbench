/* Observation summaries: textContent only; no document bodies or SQL are rendered. */
window.RequestDiagnostics={render(value){
  if(!value||value.version!==1)return null;
  const make=(tag,text,cls)=>{const el=document.createElement(tag);if(text!==undefined)el.textContent=text;if(cls)el.className=cls;return el;};
  const root=make('details',undefined,'request-diagnostics');root.append(make('summary','참고 자료·처리 기록'));
  if(value.unavailable){root.append(make('p','이 요청의 진단 기록을 수집하지 못했습니다.'));return root;}
  root.append(make('p','AI 호출 '+value.modelCalls+'회 · 전체 '+(value.totalMs/1000).toFixed(1)+'초'));
  const phases={received:'요청 준비',knowledge:'스키마·문서 준비',model:'AI 응답',schema:'추가 스키마 준비',lookup:'중간 대상 조회',validation:'SQL 검증',query:'데이터 조회',preview:'변경 미리보기',export_read:'추출 데이터 조회',export_serialize:'INSERT 생성'};
  const times=make('ul');
  for(const [key,phase] of Object.entries(value.phases||{}))if(phases[key])times.append(make('li',phases[key]+' · '+(phase.ms/1000).toFixed(1)+'초'+(phase.count>1?' · '+phase.count+'회':'')));
  root.append(times);
  if(value.retrieval){
    const r=value.retrieval;root.append(make('p','문서 검색 후보 '+r.candidateCount+'개 · 전달 '+r.includedCount+'개'));
    const kinds={source:'참조 문서',note:'개인 노트',analysis:'AI 분석 초안',memory:'승인 기억',document:'검토 문서'};
    const reasons={budget:'문맥 한도',rank:'관련도 순위',no_match:'검색어 불일치',excerpt:'발췌',whole:'전체 안내'};
    const sources=make('ul',undefined,'diagnostic-sources');
    for(const s of r.sources||[]){
      const row=make('li');row.append(make('span',(s.status==='included'?'전달':'미전달')+' · '+(kinds[s.kind]||s.kind)+' · '+s.title),make('small',(reasons[s.reason]||s.reason)+' · 내용 지문 '+s.version.slice(0,12)));
      row.title=s.id+' · '+s.version;sources.append(row);
    }
    root.append(sources);if(r.unlistedCount)root.append(make('small','표시 한도로 '+r.unlistedCount+'개 항목 생략'));
  }else root.append(make('p','문서 검색 기록 없음'));
  if(value.schemaExpanded?.length)root.append(make('p','추가 확인 스키마: '+value.schemaExpanded.map(t=>t.schema+'.'+t.name).join(', ')));
  if(value.lookupTables?.length)root.append(make('p','중간 대상 조회 테이블: '+value.lookupTables.map(t=>t.schema+'.'+t.name).join(', ')));
  root.append(make('p','검증된 SQL의 테이블: '+((value.tables||[]).map(t=>(t.schema?t.schema+'.':'')+t.name).join(', ')||'기록 없음')));
  root.append(make('small','문서 전달과 테이블 목록은 업무 규칙 반영이나 결과 정확성의 증명이 아닙니다. 단계 시간에는 해당 단계의 로컬 처리도 포함됩니다.'));
  return root;
}};
