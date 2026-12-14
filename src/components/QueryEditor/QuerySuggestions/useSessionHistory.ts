import { useState } from 'react';

import { DataQueryRequest, HistoryItem, PanelData } from '@grafana/data';
import { DataQuery } from '@grafana/schema';

import { Query } from '../../../types';

import { collapseWhitespace } from './queryPrefix';

type SessionHistory = Array<HistoryItem<Query>>;

const MAX_SESSION_ITEMS = 100;

const hasExpr = (query: DataQuery): query is Query => 'expr' in query && typeof query.expr === 'string';

/** A query of a panel with the Mixed data source names its data source. Other queries belong to the data source of the editor */
const isQueryOf = (datasourceType: string, query: DataQuery): boolean => {
  const queryType = query.datasource?.type;
  return queryType === undefined || queryType === datasourceType;
};

const textKey = (item: HistoryItem<Query>): string => collapseWhitespace(item.query.expr);

/** Puts the queries of the request before the history and removes their earlier runs from the history */
export const addRanQueries = (
  history: SessionHistory,
  request: DataQueryRequest,
  datasourceType: string
): SessionHistory => {
  const ranItems = request.targets
    .filter((query) => isQueryOf(datasourceType, query))
    .filter(hasExpr)
    .map((query) => ({ ts: request.startTime, query }));
  const ranTexts = new Set(ranItems.map(textKey));
  const earlierItems = history.filter((item) => !ranTexts.has(textKey(item)));

  return [...ranItems, ...earlierItems].slice(0, MAX_SESSION_ITEMS);
};

/** Returns the queries of the data source from the last request before the mount and from each later request, the newest first */
export const useSessionHistory = (datasourceType: string, data?: PanelData): SessionHistory => {
  const [sessionHistory, setSessionHistory] = useState<SessionHistory>([]);
  const [lastRequest, setLastRequest] = useState<PanelData['request']>();
  const request = data?.request;

  if (request && request !== lastRequest) {
    setLastRequest(request);
    setSessionHistory(addRanQueries(sessionHistory, request, datasourceType));
  }

  return sessionHistory;
};
