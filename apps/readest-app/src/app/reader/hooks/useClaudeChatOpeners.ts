import { useCallback } from 'react';
import { useEnv } from '@/context/EnvContext';
import { useNotebookStore } from '@/store/notebookStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { useSettingsStore } from '@/store/settingsStore';
import { saveSysSettings } from '@/helpers/settings';
import type { ClaudeAskOpeners } from '@/services/claudeCode/panel';

/** Store setters for opening the Claude chat, with the docked layout saved. */
export const useClaudeChatOpeners = (): Omit<ClaudeAskOpeners, 'setPending'> => {
  const { envConfig } = useEnv();
  const { setNotebookActiveTab, setNotebookVisible, setNotebookPin } = useNotebookStore();
  const { setSideBarBookKey } = useSidebarStore();

  const pinNotebook = useCallback(() => {
    setNotebookPin(true);
    const { globalReadSettings } = useSettingsStore.getState().settings;
    if (globalReadSettings.isNotebookPinned && globalReadSettings.notebookActiveTab === 'ai')
      return;
    saveSysSettings(envConfig, 'globalReadSettings', {
      ...globalReadSettings,
      isNotebookPinned: true,
      notebookActiveTab: 'ai',
    });
  }, [envConfig, setNotebookPin]);

  return { setSideBarBookKey, setNotebookActiveTab, setNotebookVisible, pinNotebook };
};
