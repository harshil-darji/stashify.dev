// OWNER: S14 settings-memory. Searchable index of every individual setting, by section.
// The search box matches section names, section keywords and these rows.
import { AI_CALL_NAME } from '../../../shared/brand';

export interface SettingItem {
  id: string;
  label: string;
  keywords: string[];
}

export const SECTION_ITEMS: Record<string, SettingItem[]> = {
  customize: [
    { id: 'defaultMode', label: 'New notes start', keywords: ['mode', 'read along', 'only when asked', 'default', 'quiet', 'automatic'] },
    { id: 'pace', label: 'Reading pace', keywords: ['speed', 'slow', 'regular', 'pause', 'wait', 'delay', 'idle'] },
    { id: 'placement', label: 'Where notes sit', keywords: ['margin', 'placement', 'left', 'right', 'both', 'marks', 'layout', 'cards'] },
    { id: 'webDefault', label: 'Web lookups in new notes', keywords: ['web', 'internet', 'search', 'sources', 'citations'] },
    { id: 'workspaceSearch', label: 'Chat can search your other notes', keywords: ['workspace', 'library', 'other notes', 'chat', 'search'] },
  ],
  appearance: [
    { id: 'theme', label: 'Theme', keywords: ['dark', 'light', 'system', 'night', 'mode', 'colour', 'color'] },
    { id: 'textSize', label: 'Text size', keywords: ['font', 'size', 'bigger', 'smaller', 'zoom', 'large', 'small'] },
    { id: 'pageWidth', label: 'Page width', keywords: ['column', 'width', 'wide', 'narrow', 'measure'] },
    { id: 'aiLettering', label: `${AI_CALL_NAME}'s lettering`, keywords: ['font', 'serif', 'sans', 'italic', 'typeface', 'ai'] },
    { id: 'inkColor', label: `${AI_CALL_NAME}'s ink`, keywords: ['ink', 'colour', 'color', 'graphite', 'indigo', 'moss', 'rust', 'plum', 'teal', 'ochre', 'ai'] },
  ],
  voice: [
    { id: 'voiceName', label: 'Reading voice', keywords: ['voice', 'speech', 'tts', 'speak', 'audio'] },
    { id: 'voiceSpeed', label: 'Speaking speed', keywords: ['rate', 'speed', 'faster', 'slower', 'voice'] },
    { id: 'autoSpeak', label: 'Read new notes aloud', keywords: ['auto', 'speak', 'aloud', 'audio', 'listen'] },
  ],
  'about-you': [
    { id: 'memory', label: `What ${AI_CALL_NAME} knows about you`, keywords: ['memory', 'remember', 'about me', 'context', 'personal', 'facts', 'forget'] },
  ],
  profile: [
    { id: 'displayName', label: 'Your name', keywords: ['name', 'display', 'profile'] },
    { id: 'email', label: 'Email', keywords: ['email', 'address', 'account'] },
    { id: 'ownKey', label: 'Your own AI key', keywords: ['api', 'key', 'openai', 'model', 'base url', 'endpoint', 'ollama', 'provider', 'token'] },
    { id: 'signOut', label: 'Sign out', keywords: ['log out', 'logout', 'sign out', 'leave'] },
    { id: 'deleteAccount', label: 'Delete account', keywords: ['remove', 'erase', 'close account', 'delete', 'data'] },
  ],
  usage: [
    { id: 'usageCount', label: 'Responses this month', keywords: ['usage', 'limit', 'quota', 'count', 'plan', 'remaining'] },
  ],
  help: [
    { id: 'shortcuts', label: 'Keyboard shortcuts', keywords: ['keys', 'keyboard', 'hotkeys', 'shortcut'] },
    { id: 'howto', label: 'Getting around', keywords: ['help', 'how', 'guide', 'tips', 'call', 'ask'] },
  ],
};
