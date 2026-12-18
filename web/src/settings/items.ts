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
  ai: [
    { id: 'aiEngine', label: 'AI engine', keywords: ['engine', 'subscription', 'claude', 'claude code', 'codex', 'chatgpt', 'grok', 'gemini', 'opencode', 'copilot', 'cursor', 'pi', 'acp', 'cli', 'command line', 'model', 'local'] },
    { id: 'ownKey', label: 'Your own AI key', keywords: ['api', 'key', 'openai', 'model', 'base url', 'endpoint', 'ollama', 'lm studio', 'openrouter', 'provider', 'token'] },
  ],
  profile: [
    { id: 'displayName', label: 'Your name', keywords: ['name', 'display', 'profile'] },
    { id: 'email', label: 'Email', keywords: ['email', 'address', 'account'] },
    { id: 'signOut', label: 'Sign out', keywords: ['log out', 'logout', 'sign out', 'leave'] },
    { id: 'deleteAccount', label: 'Delete account', keywords: ['remove', 'erase', 'close account', 'delete', 'data'] },
  ],
  apps: [
    { id: 'appsCatalog', label: 'Apps you can connect', keywords: ['connect', 'connectors', 'apps', 'mcp', 'integrations', 'linear', 'github', 'slack', 'gmail', 'calendar'] },
    { id: 'appsAccess', label: `What ${AI_CALL_NAME} may do in each app`, keywords: ['access', 'read', 'write', 'off', 'permissions', 'tools', 'approve'] },
    { id: 'appsCustom', label: 'Custom app servers', keywords: ['custom', 'server', 'url', 'mcp', 'add'] },
  ],
  devices: [
    { id: 'password', label: 'Password', keywords: ['password', 'change password', 'set password', 'sign in'] },
    { id: 'pairingCode', label: 'Sign in on another device', keywords: ['pair', 'pairing', 'code', 'phone', 'device', 'link'] },
    { id: 'devices', label: 'Signed-in devices', keywords: ['devices', 'sessions', 'browsers', 'sign out', 'revoke', 'rename'] },
  ],
  access: [
    { id: 'signInMode', label: 'When to ask for sign-in', keywords: ['sign in', 'password', 'optional', 'automatic', 'home', 'network', 'always', 'never', 'local'] },
    { id: 'ownerPassword', label: 'Your password', keywords: ['password', 'remove password', 'no password', 'optional'] },
    { id: 'signups', label: 'Who can sign up', keywords: ['sign-ups', 'signups', 'open', 'invite only', 'register'] },
    { id: 'invites', label: 'Invites', keywords: ['invite', 'link', 'people', 'add'] },
    { id: 'members', label: 'Members', keywords: ['members', 'people', 'accounts', 'users', 'owner'] },
    { id: 'googleClient', label: 'Google sign-in', keywords: ['google', 'oauth', 'client id', 'client secret', 'redirect'] },
  ],
  usage: [
    { id: 'usageCount', label: 'Responses this month', keywords: ['usage', 'limit', 'quota', 'count', 'plan', 'remaining'] },
  ],
  help: [
    { id: 'shortcuts', label: 'Keyboard shortcuts', keywords: ['keys', 'keyboard', 'hotkeys', 'shortcut'] },
    { id: 'howto', label: 'Getting around', keywords: ['help', 'how', 'guide', 'tips', 'call', 'ask'] },
  ],
};
