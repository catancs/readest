import React from 'react';
import { PiSparkle } from 'react-icons/pi';

import Button from '@/components/Button';
import { useEnv } from '@/context/EnvContext';
import { useTranslation } from '@/hooks/useTranslation';
import { useResponsiveSize } from '@/hooks/useResponsiveSize';
import { useSettingsStore } from '@/store/settingsStore';
import { useNotebookStore } from '@/store/notebookStore';
import { useSidebarStore } from '@/store/sidebarStore';
import { isClaudeCodeChatActive, toggleClaudeChat } from '@/services/claudeCode/panel';
import { useClaudeChatOpeners } from '../hooks/useClaudeChatOpeners';

const ClaudeChatToggler: React.FC<{ bookKey: string }> = ({ bookKey }) => {
  const _ = useTranslation();
  const { appService } = useEnv();
  const { settings } = useSettingsStore();
  const { isNotebookVisible, notebookActiveTab } = useNotebookStore();
  const { sideBarBookKey } = useSidebarStore();
  const openers = useClaudeChatOpeners();
  const iconSize18 = useResponsiveSize(18);

  if (!isClaudeCodeChatActive(settings?.aiSettings, !!appService?.isMobile)) return null;

  const open = isNotebookVisible && notebookActiveTab === 'ai' && sideBarBookKey === bookKey;
  return (
    <Button
      icon={<PiSparkle size={iconSize18} className={open ? 'text-primary' : 'text-base-content'} />}
      onClick={() =>
        toggleClaudeChat(bookKey, { isNotebookVisible, notebookActiveTab, sideBarBookKey }, openers)
      }
      label={_('AI Chat')}
    />
  );
};

export default ClaudeChatToggler;
