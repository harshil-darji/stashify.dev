// OWNER: S14 settings-memory. REGISTRY of settings sections. S12 owns PersonasSection.
import type { ComponentType } from 'react';
import { PersonasSection } from '../../personas/PersonasSection';
import { SECTION_ITEMS, type SettingItem } from '../items';
import { ReadingSection } from './ReadingSection';
import { AppearanceSection } from './AppearanceSection';
import { VoiceSection } from './VoiceSection';
import { AboutYouSection } from './AboutYouSection';
import { ProfileSection } from './ProfileSection';
import { UsageSection } from './UsageSection';
import { HelpSection } from './HelpSection';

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
  { id: 'customize', label: 'Reading', keywords: ['read along', 'mode', 'pace', 'margin', 'web'], Component: ReadingSection, items: SECTION_ITEMS.customize },
  { id: 'appearance', label: 'Appearance', keywords: ['look', 'theme', 'font', 'display'], Component: AppearanceSection, items: SECTION_ITEMS.appearance },
  { id: 'voice', label: 'Voice', keywords: ['speech', 'read aloud', 'audio'], Component: VoiceSection, items: SECTION_ITEMS.voice },
  { id: 'about-you', label: 'About you', keywords: ['memory', 'remember', 'personal'], Component: AboutYouSection, items: SECTION_ITEMS['about-you'] },
  { id: 'reviewers', label: 'Reviewers', keywords: ['persona', 'reviewer', 'voice', 'tone'], Component: PersonasSection },
  { id: 'profile', label: 'Profile', keywords: ['account', 'name', 'key', 'sign out'], Component: ProfileSection, items: SECTION_ITEMS.profile },
  { id: 'usage', label: 'Usage', keywords: ['limit', 'quota'], Component: UsageSection, items: SECTION_ITEMS.usage },
  { id: 'help', label: 'Help', keywords: ['shortcuts', 'keyboard', 'guide'], Component: HelpSection, items: SECTION_ITEMS.help },
];
