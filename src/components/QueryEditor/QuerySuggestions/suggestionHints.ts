import { Hint } from '../TemplateBuilder/keyboardHints';

import { SuggestionRow } from './types';

interface SuggestionHintsState {
  activeRowKind?: SuggestionRow['kind'];
  hasGhostText: boolean;
}

const NAVIGATE_HINT: Hint = { keys: ['↑↓'], label: 'Navigate' };

/** Hints for the footer of the suggestions panel */
export const getSuggestionHints = ({ activeRowKind, hasGhostText }: SuggestionHintsState): Hint[] => {
  if (activeRowKind === 'action') {
    return [NAVIGATE_HINT, { keys: ['Enter'], label: 'Open' }];
  }
  if (activeRowKind) {
    return [
      NAVIGATE_HINT,
      { keys: ['Enter'], label: 'Insert' },
      { keys: ['Shift', 'Enter'], label: 'Insert and run' },
    ];
  }

  const hints: Hint[] = [{ keys: ['↓'], label: 'To the list' }];
  if (hasGhostText) {
    hints.push({ keys: ['Tab'], label: 'Accept' });
  }
  hints.push({ keys: ['Shift', 'Enter'], label: 'Run' });
  return hints;
};
