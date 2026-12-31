import { AdHocFilter, Query, QueryEditorMode } from '../../../types';

import { applyPatternFilters, PatternFilter } from './patterns/patternFilters';

/**
 * Builds the query the drawer runs, which is also what "Go to editor" applies. The drilldown
 * deliberately ignores the editor's narrowing (its expression and stream filters) and explores
 * the whole stream (`*`) through its own chips and pattern filters only, so the editor's
 * original expression and stream filters are replaced rather than merged
 */
export function buildDrawerQuery(query: Query, filters: AdHocFilter[], patternFilters: PatternFilter[]): Query {
  return {
    ...query,
    expr: applyPatternFilters('*', patternFilters),
    adHocFilters: filters.length ? filters : undefined,
    streamFilters: undefined,
  };
}

/**
 * Query written back by "Go to editor". Beta Builder renders `templateBuilder` and later
 * overwrites `expr` from that model, so a builder session is switched to Code. Code shows
 * the LogsQL the drawer just built; returning to the builder already warns when the two differ.
 */
export function queryAppliedToEditor(query: Query, drawerQuery: Query): Query {
  if (query.editorMode !== QueryEditorMode.Builder) {
    return drawerQuery;
  }
  return { ...drawerQuery, editorMode: QueryEditorMode.Code };
}
