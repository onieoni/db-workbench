import {useEffect, useState} from 'react';
import {defaultProvider, noModel, savePreference, set, useStore, type ThemeChoice} from '../../store';
import {useDialog} from '../../useDialog';

// 설정: the theme (시스템 설정 따름 / 라이트 / 다크) applies at once and is saved in the app preferences.
export function SettingsDialog() {
  const open = useStore(state => state.settingsOpen);
  const catalog = useStore(state => state.providerCatalog);
  const provider = useStore(defaultProvider);
  const modelOff = useStore(noModel);
  const version = useStore(state => state.appVersion);
  const savedTheme = useStore(state => state.preferences.theme);
  const [theme, setTheme] = useState<ThemeChoice>('system');
  // The saved preference can change the theme after startup; read the applied choice whenever the window opens.
  useEffect(() => { if (open) setTheme(DbwTheme.get()); }, [open, savedTheme]);
  const ref = useDialog(open);
  const close = () => set({settingsOpen: false});
  const choose = (value: ThemeChoice) => {
    DbwTheme.set(value);
    setTheme(value);
    savePreference({theme: value}, '테마 설정을 저장하지 못했습니다');
  };
  const radio = (value: ThemeChoice) => ({type: 'radio', name: 'theme', value, checked: theme === value, onChange: () => choose(value)});
  return (
    <dialog id="settings-dialog" aria-labelledby="settings-title" ref={ref} onClose={close}>
      <div className="dialog-heading">
        <h2 id="settings-title">설정</h2>
        <button data-close="settings-dialog" type="button" aria-label="닫기" onClick={close}>✕</button>
      </div>
      <fieldset className="settings-theme">
        <legend>화면 테마</legend>
        <label className="check">
          <input {...radio('system')} />
          {"시스템 설정 따름 "}
          <small className="muted">macOS의 라이트/다크 모드를 따라 바뀝니다</small>
        </label>
        <label className="check">
          <input {...radio('light')} />
          라이트
        </label>
        <label className="check">
          <input {...radio('dark')} />
          다크
        </label>
      </fieldset>
      <fieldset className="settings-theme">
        <legend>기본 AI 모델</legend>
        <select id="default-provider" aria-label="기본 AI 모델" value={provider} disabled={modelOff}
          onChange={event => {
            set({provider: event.target.value});
            savePreference({defaultProvider: event.target.value}, '기본 AI 모델 설정을 저장하지 못했습니다');
          }}>
          {catalog.map(item => (
            <option key={item.id} value={item.id} disabled={!item.available}>{item.label + (item.available ? '' : ' · 미설치')}</option>
          ))}
        </select>
        <small className="muted settings-note">스키마 자동 분석·스키마 대화·기억 확인처럼 모델 선택이 없는 작업에 씁니다. 대화 입력창의 모델 선택도 이 모델로 시작합니다.</small>
      </fieldset>
      <p className="muted settings-version" id="settings-version">{version ? 'DB Workbench ' + version : ''}</p>
      <div className="dialog-actions">
        <button data-close="settings-dialog" type="button" className="primary" onClick={close}>닫기</button>
      </div>
    </dialog>
  );
}
