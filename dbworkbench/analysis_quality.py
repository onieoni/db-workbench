"""Versioned structure for unapproved analysis guidance, not a source of business facts."""
VERSION=2
MAX_CONTEXT=8000  # Leave room for the source label within the retrieval budget.
FIELDS={'rowMeaning':'한 행의 의미','lookupRules':'조회 기준','relationshipRules':'관계와 조인','scopeRules':'포함·제외 범위','exceptions':'예외·주의점'}
UNKNOWN='미확인 — 구조만으로 확정하지 않습니다. 사용자 확인이 필요합니다.'

def validate(value):
    if not isinstance(value,dict) or not {'summary','notes'}<=set(value)<={'summary','notes','questions','quality'}:
        raise ValueError('AI 테이블 설명 형식이 올바르지 않습니다.')
    if any(not isinstance(value[k],str) or len(value[k])>4000 for k in ('summary','notes')):raise ValueError('AI 테이블 설명 길이가 올바르지 않습니다.')
    questions=value.get('questions',[])
    if not isinstance(questions,list) or len(questions)>3 or any(not isinstance(q,str) or not q.strip() or len(q)>500 for q in questions):raise ValueError('AI 확인 질문 형식이 올바르지 않습니다.')
    quality=value.get('quality')
    if quality is not None:
        if not isinstance(quality,dict) or set(quality)!=set(FIELDS) or any(not isinstance(v,str) or not v.strip() or len(v)>1000 for v in quality.values()):
            raise ValueError('AI 분석 품질 항목을 확인하세요.')
        if len(value['summary'])+len(value['notes'])+sum(map(len,quality.values()))>5200:raise ValueError('AI 분석 안내가 너무 깁니다. 예외를 포함해 간결하게 작성하세요.')

def questions(info):
    if info.get('questions'):return info['questions']
    quality=info.get('quality') or {}
    unknown=[title for key,title in FIELDS.items() if not quality.get(key) or '미확인' in quality[key]]
    if unknown:return ['미확인인 '+', '.join(unknown[:3])+'에 대해 알고 있는 업무 기준과 예외를 알려주세요. 모르면 건너뛰어도 됩니다.']
    return []

def guidance(table,info,at,provider,schema_at=None):
    validate(info)
    def quote(text):return '\n'.join('> '+line for line in text.splitlines())
    lines=['# '+table['schema']+'.'+table['name'],'','문서 형식: 2 · 분석 시각: '+at,
           '스키마 확인 시각: '+str(schema_at or '미확인'),
           '출처: 수집된 스키마 및 구조 기반 AI 해석 ('+provider+'). 실제 데이터 행은 확인하지 않았습니다.',
           '상태: AI 초안·미승인. 업무 규칙과 관계 해석은 검토 전 추정입니다. 승인한 DB 기억과 검토 문서를 우선하세요.',
           '', '## 테이블 역할 (추정)',quote(info['summary'] or UNKNOWN)]
    for key,title in FIELDS.items():lines.extend(['','## '+title+' (AI 초안)',quote((info.get('quality') or {}).get(key) or UNKNOWN)])
    lines.extend(['','## 추가 확인 사항',quote(info['notes'] or UNKNOWN),'','## 확인 질문'])
    lines.extend(quote(q) for q in questions(info))
    if not questions(info):lines.append('질문이 생성되지 않았습니다. 미확인 항목이 검증되었다는 뜻은 아닙니다.')
    return '\n'.join(lines)+'\n'

def verified_relations(table):
    import json
    lines=['## 수집 구조에서 확인한 키와 관계','기본키: '+json.dumps(table.get('primaryKey',[]),ensure_ascii=False),
           'FK는 수집된 제약 정의입니다. 조회 포함 범위·업무 의미·실제 행 수를 확정하지 않습니다.']
    for fk in table.get('foreignKeys',[]):
        lines.append('- '+json.dumps({key:fk.get(key) for key in ('column_name','referenced_table_schema','referenced_table_name','referenced_column_name')},ensure_ascii=False))
    if not table.get('foreignKeys'):lines.append('수집된 FK가 없습니다. 업무 관계가 없다는 뜻은 아닙니다.')
    return '\n'.join(lines)
