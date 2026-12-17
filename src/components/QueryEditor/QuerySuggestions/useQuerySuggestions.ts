import { useEffect, useMemo, useRef, useState } from 'react';
import { useLatest } from 'react-use';

import { QueryInputHandle } from '../../monaco-query-field/queryInput';
import { useDropdownNavigation } from '../TemplateBuilder/hooks/useDropdownNavigation';

import { buildSections } from './buildSections';
import { EXAMPLE_GROUPS } from './exampleQueries';
import { getGhostText } from './ghostText';
import { getPanelChange } from './panelChange';
import { getSuggestionHints } from './suggestionHints';
import { HistoryQuery, PanelView, SuggestionRow } from './types';

interface QuerySuggestionsOptions {
  input: QueryInputHandle;
  historyQueries: HistoryQuery[];
}

/** Holds the state of the suggestions panel and connects it to the query editor */
export const useQuerySuggestions = ({ input, historyQueries }: QuerySuggestionsOptions) => {
  const [inputState, setInputState] = useState(input.getState);
  const [isClosed, setIsClosed] = useState(true);
  const [view, setView] = useState<PanelView>('default');
  const previousStateRef = useRef(inputState);

  const sections = useMemo(
    () =>
      buildSections({
        typedText: inputState.text,
        isCaretAtEnd: inputState.isCaretAtEnd,
        view,
        historyQueries,
        exampleGroups: EXAMPLE_GROUPS,
      }),
    [inputState.text, inputState.isCaretAtEnd, view, historyQueries]
  );
  const rows = useMemo(() => sections.flatMap((section) => section.rows), [sections]);
  const isOpen = !isClosed && inputState.isFocused && rows.length > 0;

  const { highlightedIndex, setHighlightedIndex, handleNavigationKeyDown, listRef } = useDropdownNavigation({
    itemCount: rows.length,
    isOpen,
  });
  const activeRow: SuggestionRow | undefined = isOpen ? rows[highlightedIndex] : undefined;

  const showView = (nextView: PanelView) => {
    setView(nextView);
    setHighlightedIndex(-1);
  };

  const closePanel = () => {
    setIsClosed(true);
    showView('default');
  };

  useEffect(() => {
    return input.subscribe((nextState) => {
      const panelChange = getPanelChange(previousStateRef.current, nextState);
      previousStateRef.current = nextState;
      setInputState(nextState);
      if (panelChange === 'keep') {
        return;
      }
      setIsClosed(panelChange === 'close');
      setView('default');
      setHighlightedIndex(-1);
    });
  }, [input, setHighlightedIndex]);

  const pickRow = (row: SuggestionRow) => {
    if (row.kind === 'action') {
      showView(row.view);
      return;
    }
    input.replaceText(row.text);
    closePanel();
  };

  const handleArrowDown = (event: KeyboardEvent): boolean => {
    if (isOpen) {
      return handleNavigationKeyDown(event);
    }
    const canOpen = inputState.isCaretOnLastLine && rows.length > 0;
    if (canOpen) {
      setIsClosed(false);
    }
    return canOpen;
  };

  const handleArrowUp = (event: KeyboardEvent): boolean => {
    if (activeRow) {
      return handleNavigationKeyDown(event);
    }
    if (isOpen) {
      closePanel();
    }
    return false;
  };

  const handlePickKey = (): boolean => {
    if (!activeRow) {
      return false;
    }
    pickRow(activeRow);
    return true;
  };

  const handleRunKey = (): boolean => {
    if (!activeRow) {
      closePanel();
      return false;
    }
    pickRow(activeRow);
    if (activeRow.kind !== 'action') {
      input.runQuery();
    }
    return true;
  };

  const handleEscape = (): boolean => {
    if (activeRow) {
      setHighlightedIndex(-1);
      return true;
    }
    if (isOpen) {
      closePanel();
    }
    return isOpen;
  };

  const keyHandlers: Record<string, (event: KeyboardEvent) => boolean> = {
    ArrowDown: handleArrowDown,
    ArrowUp: handleArrowUp,
    Enter: handlePickKey,
    Tab: handlePickKey,
    Escape: handleEscape,
  };
  const handlersRef = useLatest({ keyHandlers, handleRunKey });

  useEffect(() => {
    input.setKeyHandler((event) => {
      const { keyHandlers, handleRunKey } = handlersRef.current;
      if (event.shiftKey) {
        return handleRunKey();
      }
      return keyHandlers[event.key]?.(event) ?? false;
    });
  }, [input, handlersRef]);

  const ghostText = inputState.isFocused
    ? getGhostText({ typedText: inputState.text, isCaretAtEnd: inputState.isCaretAtEnd, activeRow, historyQueries })
    : '';

  useEffect(() => {
    input.showGhostText({ afterText: inputState.text, ghostText });
  }, [input, inputState.text, ghostText]);

  return {
    isOpen,
    view,
    sections,
    activeRow,
    listRef,
    hints: getSuggestionHints({ activeRowKind: activeRow?.kind, hasGhostText: ghostText !== '' }),
    pickRow,
  };
};
