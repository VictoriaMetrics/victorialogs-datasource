import { HistoryItem } from '@grafana/data';

import { Query } from '../../../types';

import { collapseWhitespace, isStartQuery } from './queryPrefix';
import { HistoryQuery } from './types';

const toHistoryQuery = (item: HistoryItem<Query>): HistoryQuery => ({
  text: typeof item.query.expr === 'string' ? item.query.expr.trim() : '',
  timestampMs: item.ts,
});

/** Returns the expressions of the history items, the newest first, without the start queries and the repeats */
export const getHistoryQueries = (items: Array<HistoryItem<Query>>): HistoryQuery[] => {
  const newestFirst = items
    .map(toHistoryQuery)
    .filter((query) => !isStartQuery(query.text))
    .sort((first, second) => second.timestampMs - first.timestampMs);

  const seenTexts = new Set<string>();
  const uniqueQueries: HistoryQuery[] = [];
  for (const query of newestFirst) {
    const key = collapseWhitespace(query.text);
    if (!seenTexts.has(key)) {
      seenTexts.add(key);
      uniqueQueries.push(query);
    }
  }
  return uniqueQueries;
};
