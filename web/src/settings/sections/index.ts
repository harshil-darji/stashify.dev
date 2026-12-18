// OWNER: S14 settings-memory. REGISTRY of settings sections. S12 owns PersonasSection.
import type { ComponentType } from 'react';
import { PersonasSection } from '../../personas/PersonasSection';
import { SECTION_ITEMS, type SettingItem } from '../items';
import { ReadingSection } from './ReadingSection';
import { AppearanceSection } from './AppearanceSection';
import { VoiceSection } from './VoiceSection';
import { AboutYouSection } from './AboutYouSection';
import { ProfileSection } from './ProfileSection';
import { AiSection } from './AiSection';
import { UsageSection } from './UsageSection';
import { HelpSection } from './HelpSection';
import { AppsSection } from './AppsSection';
import { DevicesSection } from './DevicesSection';
import { AccessSection } from './AccessSection';

export interface SettingsSection {
  id: string;
  label: string;
  /** Words matched by the settings search box. */
  keywords: string[];
  Component: ComponentType;
  /** Individual settings inside the section, also matched by the search box. */
  items?: SettingItem[];
}

export const SETTINGS_SECTIONS: SettingsSection[] = [
  { id: 'ai', label: 'AI', keywords: ['ai', 'engine', 'claude', 'codex', 'grok', 'cli', 'subscription', 'model', 'api key', 'openai', 'ollama'], Component: AiSection, items: SECTION_ITEMS.ai },
  { id: 'customize', label: 'Reading', keywords: ['read along', 'mode', 'pace', 'margin', 'web'], Component: ReadingSection, items: SECTION_ITEMS.customize },
  { id: 'appearance', label: 'Appearance', keywords: ['look', 'theme', 'font', 'display'], Component: AppearanceSection, items: SECTION_ITEMS.appearance },
  { id: 'voice', label: 'Voice', keywords: ['speech', 'read aloud', 'audio'], Component: VoiceSection, items: SECTION_ITEMS.voice },
  { id: 'about-you', label: 'About you', keywords: ['memory', 'remember', 'personal'], Component: AboutYouSection, items: SECTION_ITEMS['about-you'] },
  { id: 'reviewers', label: 'Reviewers', keywords: ['persona', 'reviewer', 'voice', 'tone'], Component: PersonasSection },
  { id: 'apps', label: 'Connect apps', keywords: ['connectors', 'apps', 'mcp', 'integrations', 'notion', 'linear', 'github'], Component: AppsSection, items: SECTION_ITEMS.apps },
  { id: 'profile', label: 'Profile', keywords: ['account', 'name', 'sign out'], Component: ProfileSection, items: SECTION_ITEMS.profile },
  { id: 'devices', label: 'Sign-in & devices', keywords: ['password', 'devices', 'sessions', 'pair', 'code', 'sign out'], Component: DevicesSection, items: SECTION_ITEMS.devices },
  { id: 'access', label: 'People & access', keywords: ['invite', 'sign-ups', 'members', 'google', 'owner'], Component: AccessSection, items: SECTION_ITEMS.access },
  { id: 'usage', label: 'Usage', keywords: ['limit', 'quota'], Component: UsageSection, items: SECTION_ITEMS.usage },
  { id: 'help', label: 'Help', keywords: ['shortcuts', 'keyboard', 'guide'], Component: HelpSection, items: SECTION_ITEMS.help },
];
