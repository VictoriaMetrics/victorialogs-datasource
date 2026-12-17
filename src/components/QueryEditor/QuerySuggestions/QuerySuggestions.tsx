import React, { useMemo } from 'react';

import { HistoryItem, PanelData } from '@grafana/data';

import { Query } from '../../../types';
import { QueryInputHandle } from '../../monaco-query-field/queryInput';

import { QuerySuggestionsPanel } from './QuerySuggestionsPanel';
import { getHistoryQueries } from './historyQueries';
import { useQuerySuggestions } from './useQuerySuggestions';
import { useSessionHistory } from './useSessionHistory';

const FULL_LIST_MAX_HEIGHT_PX = 420;

interface Props {
  input: QueryInputHandle;
  datasourceType: string;
  history?: Array<HistoryItem<Query>>;
  panelData?: PanelData;
}

/** The panel with the query history and the query examples under the query editor */
export const QuerySuggestions: React.FC<Props> = ({ input, datasourceType, history, panelData }) => {
  const sessionHistory = useSessionHistory(datasourceType, panelData);
  const historyQueries = useMemo(
    () => getHistoryQueries([...sessionHistory, ...(history ?? [])]),
    [sessionHistory, history]
  );
  const suggestions = useQuerySuggestions({ input, historyQueries });

  if (!suggestions.isOpen) {
    return null;
  }

  const isFullList = suggestions.view !== 'default';

  return (
    // The floating element keeps its first height limit, so each view mounts its own panel.
    <QuerySuggestionsPanel
      key={suggestions.view}
      anchor={input.anchor}
      sections={suggestions.sections}
      activeRow={suggestions.activeRow}
      hints={suggestions.hints}
      maxHeightPx={isFullList ? FULL_LIST_MAX_HEIGHT_PX : undefined}
      listRef={suggestions.listRef}
      onPick={suggestions.pickRow}
    />
  );
};
