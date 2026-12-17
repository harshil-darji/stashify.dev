// OWNER: S14 settings-memory. REGISTRY of settings sections. S12 owns PersonasSection.
import type { ComponentType } from 'react';
import { PersonasSection } from '../../personas/PersonasSection';

export interface SettingsSection {
  id: string;
  label: string;
  /** Words matched by the settings search box. */
  keywords: string[];
  Component: ComponentType;
}

export const SETTINGS_SECTIONS: SettingsSection[] = [
  // TODO(S14): customize, about-you, profile, usage, help
  { id: 'reviewers', label: 'Reviewers', keywords: ['persona', 'reviewer', 'voice', 'tone'], Component: PersonasSection },
];
