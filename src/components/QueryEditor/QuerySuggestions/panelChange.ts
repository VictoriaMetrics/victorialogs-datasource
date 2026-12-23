import { QueryInputState } from '../../monaco-query-field/queryInput';

import { isStartQuery } from './queryPrefix';

export type PanelChange = 'open' | 'close' | 'keep';

/** Says what a change of the editor state does to the suggestions panel */
export const getPanelChange = (previous: QueryInputState, next: QueryInputState): PanelChange => {
  if (!next.isFocused) {
    return 'close';
  }
  if (next.text !== previous.text) {
    return 'open';
  }
  const gotFocus = !previous.isFocused;
  if (gotFocus && isStartQuery(next.text)) {
    return 'open';
  }
  return 'keep';
};
