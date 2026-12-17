import { Monaco, monacoTypes } from '@grafana/ui';

import { enableGhostText } from './inlineGhostProvider';
import { GhostText, QueryInputHandle, QueryInputState } from './queryInput';

interface QueryInputOptions {
  editor: monacoTypes.editor.IStandaloneCodeEditor;
  monaco: Monaco;
  anchor: HTMLElement;
  runQuery: () => void;
  onGhostTextChange: (hasGhostText: boolean) => void;
}

const EDIT_SOURCE = 'query-suggestions';
const SHOW_GHOST_TEXT_COMMAND = 'editor.action.inlineSuggest.trigger';
const HIDE_GHOST_TEXT_COMMAND = 'editor.action.inlineSuggest.hide';
const SUGGESTION_KEYS = new Set(['ArrowDown', 'ArrowUp', 'Enter', 'Tab', 'Escape']);

const isSuggestionKey = (event: KeyboardEvent): boolean => {
  if (event.isComposing) {
    return false;
  }
  if (event.altKey || event.ctrlKey || event.metaKey) {
    return false;
  }
  if (event.shiftKey) {
    return event.key === 'Enter';
  }
  return SUGGESTION_KEYS.has(event.key);
};

/** Returns the handle that the query suggestions use to read and change the Monaco editor */
export const createQueryInput = ({
  editor,
  monaco,
  anchor,
  runQuery,
  onGhostTextChange,
}: QueryInputOptions): QueryInputHandle | undefined => {
  const model = editor.getModel();
  if (!model) {
    return undefined;
  }

  let ghost: GhostText | undefined;
  let handleKey = (_event: KeyboardEvent) => false;

  const ghostTextProvider = enableGhostText(monaco, model, () => ghost);
  editor.onDidDispose(() => ghostTextProvider.dispose());

  editor.onKeyDown((event) => {
    const { browserEvent } = event;
    if (!isSuggestionKey(browserEvent)) {
      return;
    }
    if (handleKey(browserEvent)) {
      event.preventDefault();
      event.stopPropagation();
    }
  });

  const getState = (): QueryInputState => {
    const position = editor.getPosition();
    const caretOffset = position ? model.getOffsetAt(position) : 0;
    return {
      text: model.getValue(),
      isCaretAtEnd: caretOffset === model.getValueLength(),
      isCaretOnLastLine: position?.lineNumber === model.getLineCount(),
      isFocused: editor.hasTextFocus(),
    };
  };

  const subscribe = (onChange: (state: QueryInputState) => void) => {
    const notify = () => onChange(getState());
    const subscriptions = [
      editor.onDidChangeModelContent(notify),
      editor.onDidChangeCursorPosition(notify),
      editor.onDidFocusEditorText(notify),
      editor.onDidBlurEditorText(notify),
    ];
    return () => subscriptions.forEach((subscription) => subscription.dispose());
  };

  const showGhostText = (nextGhost: GhostText) => {
    ghost = nextGhost;
    const hasGhostText = nextGhost.ghostText !== '';
    onGhostTextChange(hasGhostText);
    // Monaco keeps the ghost text that it shows until it is hidden, also when the provider has a new text.
    editor.trigger(EDIT_SOURCE, HIDE_GHOST_TEXT_COMMAND, undefined);
    if (hasGhostText) {
      editor.trigger(EDIT_SOURCE, SHOW_GHOST_TEXT_COMMAND, undefined);
    }
  };

  const replaceText = (text: string) => {
    editor.pushUndoStop();
    editor.executeEdits(EDIT_SOURCE, [{ range: model.getFullModelRange(), text }]);
    editor.pushUndoStop();
    editor.setPosition(model.getPositionAt(model.getValueLength()));
    editor.focus();
  };

  return {
    anchor,
    getState,
    subscribe,
    setKeyHandler: (nextHandleKey) => {
      handleKey = nextHandleKey;
    },
    showGhostText,
    replaceText,
    runQuery,
  };
};
