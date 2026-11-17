# 디자인 시스템

화면 모양의 기준. 계획과 진행 상황: [디자인 시스템 적용 계획](superpowers/plans/2026-11-17-design-system.md).

## 토큰

`dbworkbench/static/style.css` 맨 위 블록에 모두 있다. 다크가 기본이고 `<html data-theme="light">`이면 라이트 값으로 바뀐다. 새 규칙은 아래 이름만 쓴다. 색 값(`#...`, `rgb(...)`)이나 글자 크기·둥글기 숫자를 직접 쓰지 않는다.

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
| 글자 크기 | `--text-xs` 12 · `--text-sm` 13 · `--text-md` 14 · `--text-lg` 16 · `--text-xl` 20 · `--text-2xl` 26 · `--text-display` 36 | 12px 미만은 쓰지 않는다 |
| 둥글기 | `--radius-sm` 4 · `--radius-md` 8 · `--radius-lg` 12 | 원형은 `50%` |
| 그림자 | `--shadow-sm` `--shadow-md` `--shadow-lg` | 떠 있는 줄, 메뉴·팝업, 창 |
| 기타 | `--backdrop` | 창 뒤 가림막 |

반투명 색은 토큰을 섞어 만든다: `color-mix(in srgb,var(--accent) 20%,transparent)`.

## 규칙

- 글자 색 토큰은 `--bg`, `--surface`, `--surface-hover` 위에서 두 테마 모두 대비 4.5:1 이상이다. 다른 바탕 위에 글자를 둘 때는 `node tools/screenshots.cjs`의 대비 점검으로 확인한다.
- `--primary`는 바탕(버튼 채움)에만 쓴다. 글자·선에는 `--accent-text`·`--accent`.
- 스타일은 정적 CSS에만 둔다(CSP `style-src 'self'`). React `style` 속성은 위치·크기 같은 동적 값에만.

## 점검

```bash
NODE_PATH=$HOME/node_modules node tools/screenshots.cjs build/screenshots/after
```

주요 화면 9개를 라이트·다크, 1440×900·1280×800으로 찍고 `audit.json`에 대비 미달 글자와 글자 크기 분포를 남긴다. 바꾸기 전 묶음과 나란히 놓고 의도한 변화만 있는지 본다.
