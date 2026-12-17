import { isStartQuery, restAfterPrefix } from './queryPrefix';
import { HistoryQuery, SuggestionRow } from './types';

interface GhostTextInput {
  typedText: string;
  isCaretAtEnd: boolean;
  activeRow?: SuggestionRow;
  historyQueries: HistoryQuery[];
}

const LEADING_LINE_BREAK = /^\s*\n\s*/;

/** Returns the text up to its first line break, so the preview of a row does not change the height of the editor */
export const firstLineOf = (text: string): string => {
  const textOnCurrentLine = text.replace(LEADING_LINE_BREAK, ' ');
  const [line] = textOnCurrentLine.split('\n');
  return line === textOnCurrentLine ? line : `${line} …`;
};

/** Returns the gray text that the editor shows after the typed text */
export const getGhostText = ({ typedText, isCaretAtEnd, activeRow, historyQueries }: GhostTextInput): string => {
  if (!isCaretAtEnd) {
    return '';
  }
  if (activeRow?.kind === 'action') {
    return '';
  }
  if (activeRow) {
    return firstLineOf(restAfterPrefix(activeRow.text, typedText) ?? '');
  }
  if (isStartQuery(typedText)) {
    return '';
  }

  for (const query of historyQueries) {
    const rest = restAfterPrefix(query.text, typedText);
    if (rest !== undefined) {
      return rest;
    }
  }
  return '';
};
