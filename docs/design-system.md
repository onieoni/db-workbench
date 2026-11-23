# 디자인 시스템

화면 모양의 기준. 계획과 진행 상황: [디자인 시스템 적용 계획](superpowers/plans/2026-11-17-design-system.md).

## 토큰

`dbworkbench/static/style.css` 맨 위 블록에 모두 있다. 라이트 값은 DAVinCI Design System(DDS) 팔레트(기본 색 `#065DFF`, coolgray 회색)이고, 다크 값은 같은 색상 계열로 만들었다. 다크가 기본이고 `<html data-theme="light">`이면 라이트 값으로 바뀐다. 새 규칙은 아래 이름만 쓴다. 색 값(`#...`, `rgb(...)`)이나 글자 크기·둥글기 숫자를 직접 쓰지 않는다.

| 분류 | 토큰 | 쓰임 |
|---|---|---|
| 바탕 | `--bg-sunken` `--bg` `--surface` `--surface-hover` `--surface-active` | 앱 바탕 → 패널·카드 → 마우스 올림 → 선택·눌림 |
| 테두리 | `--border` `--border-strong` | 구분선, 입력·강조 테두리 |
| 글자 | `--text-strong` `--text` `--text-muted` `--text-subtle` | 제목, 본문, 보조 설명, 가장 약한 안내 |
| 강조 | `--primary` `--primary-hover` `--on-accent` | 주 동작 버튼 바탕과 그 위 글자 |
| | `--accent` `--accent-text` `--accent-soft` `--accent-strong` `--accent-border` | 강조 선·아이콘, 링크·선택 글자, 선택 바탕(약·강), 선택 테두리 |
| 상태 | `--danger` `--danger-text` `--danger-soft` `--danger-border` | 위험(삭제·오류) |
| | `--warning-text` `--warning-soft` `--success` `--success-text` `--success-soft` | 주의, 성공 |
| 분류 색 | `--icon` `--tone-purple` `--tone-gold` | 탐색기 아이콘, 스키마·AI 질문, 테이블 묶음 |
| 코드 | `--code-keyword` `--code-string` `--code-number` `--code-ident` `--code-comment` | 편집기 구문 강조 |
| 글꼴 | Pretendard(설치된 경우) → 시스템 글꼴, 코드는 Menlo | 글꼴 파일은 앱에 넣지 않는다 |
| 글자 크기 | `--text-xs` 12 · `--text-sm` 13 · `--text-md` 14 · `--text-lg` 16 · `--text-xl` 20 · `--text-2xl` 24 · `--text-display` 36 | 12px 미만은 쓰지 않는다 |
| 간격 | `--space-1`~`--space-10`: 2 · 4 · 8 · 12 · 16 · 20 · 24 · 32 · 40 · 48 | 새 규칙의 여백·간격 |
| 둥글기 | `--radius-sm` 4 · `--radius-md` 8 · `--radius-lg` 12 · `--radius-xl` 16 | 버튼·입력 8, 카드 12, 창 16, 원형은 `50%` |
| 그림자 | `--shadow-sm` `--shadow-md` `--shadow-lg` | DDS 겹그림자. 떠 있는 줄, 메뉴·팝업, 창 |
| 움직임 | `--ease` 200ms | 마우스 올림·상태 전환 |
| 포커스 | `--focus-ring` | 입력·입력 묶음의 포커스(기본 색 2px 테두리) |
| 기타 | `--backdrop` | 창 뒤 가림막 |

반투명 색은 토큰을 섞어 만든다: `color-mix(in srgb,var(--accent) 20%,transparent)`.

## 기본 부품 (`frontend/src/components/ui.tsx`)

React 화면은 아래 부품을 쓴다. 모두 브라우저 기본 요소에 공통 클래스를 붙일 뿐이라 기존 스크립트가 만드는 화면(그리드·대화·기억 등)도 같은 클래스로 같은 모양이 된다. 나머지 속성(`id`, `onClick`, `disabled` 등)은 그대로 요소에 전달된다.

| 부품 | 쓰임 | 클래스 |
|---|---|---|
| `Button variant` | `secondary`(기본) · `primary`(주 동작, 화면·창마다 하나) · `quiet`(도구 줄, 부가 동작) · `danger`(위험 동작 글자) · `danger-solid`(되돌릴 수 없는 확정) | 없음 · `primary` · `quiet` · `danger` · `danger-solid` |
| `IconButton label` | 아이콘만 있는 버튼. `label`이 읽기 이름과 툴팁이 된다. 창 닫기(✕)도 이것 | `icon-button` |
| `Field label help helpId` | 이름표 + 입력 + 도움말 | `label`, `small` |
| `Check` | 체크박스·라디오(`type="radio"`)와 오른쪽 글자 | `check` |
| `Badge tone` | 상태 표시 | `badge`, `badge production` |
| `EmptyState` | 목록이 비었을 때 안내 | `empty` |
| `DialogHeading eyebrow title titleId onClose` | 창 머리: 맥락 한 줄, 제목, 그 아래 설명(children), ✕ 닫기 | `dialog-heading`, `eyebrow` |
| `Tabs tabs selected onSelect` | 구간 탭(밑줄). 화살표·Home·End로 이동, 선택된 탭만 Tab 순서에 | `tab-list` |

- `Button`·`IconButton`의 기본 `type`은 `button`이다. 폼 제출 버튼만 `type="submit"`을 적는다.
- 창 아래쪽 동작 줄은 `<div className="dialog-actions">`. 결과·편집기 탭처럼 닫을 수 있는 문서 탭은 `.result-tab`·`.worksheet-tab` 모양(평평하고 선택 탭 위에 강조선).
- 메뉴는 `.grid-context-menu`(탐색기·그리드 공통, 화살표·Home·End·Esc).
- 입력·선택·여러 줄 입력은 `<input>`·`<select>`·`<textarea>`를 그대로 쓴다(공통 CSS가 모양을 정한다).

## 규칙

- 글자 색 토큰은 `--bg`, `--surface`, `--surface-hover` 위에서 두 테마 모두 대비 4.5:1 이상이다. 다른 바탕 위에 글자를 둘 때는 `node tools/screenshots.cjs`의 대비 점검으로 확인한다.
- `--primary`는 바탕(버튼 채움)에만 쓴다. 글자·선에는 `--accent-text`·`--accent`.
- 스타일은 정적 CSS에만 둔다(CSP `style-src 'self'`). React `style` 속성은 위치·크기 같은 동적 값에만.

## 점검

```bash
NODE_PATH=$HOME/node_modules node tools/screenshots.cjs build/screenshots/after
```

주요 화면 9개를 라이트·다크, 1440×900·1280×800으로 찍고 `audit.json`에 대비 미달 글자와 글자 크기 분포를 남긴다. 바꾸기 전 묶음과 나란히 놓고 의도한 변화만 있는지 본다.
