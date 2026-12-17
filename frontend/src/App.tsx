import {useEffect} from 'react';
import {startUpdateChecks} from './updates';
import {defaultProvider, get, loadState, notice, set, setExplorerCollapsed, useStore} from './store';
import {AppRail} from './components/AppRail';
import {Sidebar} from './components/Sidebar';
import {MainArea} from './components/MainArea';
import {ConnectionDialog, SshHostKeyDialog} from './components/dialogs/ConnectionDialog';
import {ScopeDialog} from './components/dialogs/ScopeDialog';
import {PreviewDialog} from './components/dialogs/PreviewDialog';
import {SettingsDialog} from './components/dialogs/SettingsDialog';
import {DumpDialog} from './components/dialogs/DumpDialog';
import {StructureDialog} from './components/dialogs/StructureDialog';
import {CompareDialog} from './components/dialogs/CompareDialog';
import {DdlDialog} from './components/dialogs/DdlDialog';
import {TableDialog} from './components/dialogs/TableDialog';
import {RecordDialog} from './components/dialogs/RecordDialog';
import {ErDialog} from './components/dialogs/ErDialog';
import {UpdateDialog} from './components/dialogs/UpdateDialog';
import {TreeMenu} from './components/TreeMenu';

export function App() {
  const collapsed = useStore(state => state.explorerCollapsed);
  useEffect(() => {
    // Start with no DB selected; saved layout and theme apply once the app state is in.
    loadState()
      .then(() => {
        const {preferences} = get();
        if (preferences.theme) DbwTheme.set(preferences.theme);
        set(state => ({explorerCollapsed: preferences.explorerCollapsed === true, provider: defaultProvider(get()),
          sidePanel: preferences.sidePanel || null, lastSide: preferences.sidePanel || state.lastSide}));
      })
      .catch(error => notice('앱을 불러오지 못했습니다: ' + error.message, true))
      .finally(() => { document.documentElement.dataset.loaded = 'true'; });
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'b' || document.querySelector('dialog[open]')) return;
      event.preventDefault();
      setExplorerCollapsed(!get().explorerCollapsed);
    };
    document.addEventListener('keydown', onKey);
    startUpdateChecks();
    return () => document.removeEventListener('keydown', onKey);
  }, []);
  return (
    <>
      <AppRail />
      <div className={collapsed ? 'shell explorer-collapsed' : 'shell'}>
        <Sidebar />
        <MainArea />
      </div>
      <ConnectionDialog />
      <SshHostKeyDialog />
      <ScopeDialog />
      <PreviewDialog />
      <SettingsDialog />
      <DumpDialog />
      <StructureDialog />
      <CompareDialog />
      <DdlDialog />
      <TableDialog />
      <RecordDialog />
      <ErDialog />
      <UpdateDialog />
      <TreeMenu />
    </>
  );
}
