import { Monaco, monacoTypes } from '@grafana/ui';

import { GhostText } from './queryInput';

type GetGhostText = () => GhostText | undefined;

const NO_COMPLETIONS: monacoTypes.languages.InlineCompletions = { items: [] };

const getCompletions = (
  model: monacoTypes.editor.ITextModel,
  position: monacoTypes.Position,
  ghost?: GhostText
): monacoTypes.languages.InlineCompletions => {
  if (!ghost || ghost.ghostText === '') {
    return NO_COMPLETIONS;
  }

  const isGhostForThisText = model.getValue() === ghost.afterText;
  const isCursorAtEnd = model.getOffsetAt(position) === model.getValueLength();
  if (!isGhostForThisText || !isCursorAtEnd) {
    return NO_COMPLETIONS;
  }

  // Monaco accepts only a range inside one line, so the completion replaces the current line up to the cursor.
  const range = {
    startLineNumber: position.lineNumber,
    startColumn: 1,
    endLineNumber: position.lineNumber,
    endColumn: position.column,
  };
  const insertText = model.getValueInRange(range) + ghost.ghostText;

  return { items: [{ insertText, range }] };
};

/** Shows the text that `getGhostText` returns as inline ghost text in the editor of `model`, until the result is disposed */
export const enableGhostText = (
  monaco: Monaco,
  model: monacoTypes.editor.ITextModel,
  getGhostText: GetGhostText
): monacoTypes.IDisposable => {
  // Monaco registers a provider for a language, so the provider also gets the other editors of this language
  return monaco.languages.registerInlineCompletionsProvider(model.getLanguageId(), {
    provideInlineCompletions: (completionModel, position) => {
      return completionModel === model ? getCompletions(model, position, getGhostText()) : NO_COMPLETIONS;
    },
    freeInlineCompletions: () => {},
  });
};
