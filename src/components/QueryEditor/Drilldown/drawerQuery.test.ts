import { AdHocFilter, Query, QueryEditorMode } from '../../../types';

import { buildDrawerQuery, queryAppliedToEditor } from './drawerQuery';

const editorQuery: Query = {
  refId: 'A',
  expr: 'service:api | stats count()',
  adHocFilters: [{ key: 'old', operator: '=', value: 'x' }],
  streamFilters: [{ label: 'app', operator: 'in', values: ['web'] }],
};

const chip: AdHocFilter = { key: 'level', operator: '=', value: 'error' };

describe('buildDrawerQuery', () => {
  it('replaces the editor expression and stream filters with the drawer selection', () => {
    const result = buildDrawerQuery(editorQuery, [chip], [{ pattern: 'a', type: 'include' }]);
    expect(result).toEqual({
      refId: 'A',
      expr: '* | filter pattern_match_full("a")',
      adHocFilters: [chip],
      streamFilters: undefined,
    });
  });

  it('clears adHocFilters when the drawer has no chips', () => {
    const result = buildDrawerQuery(editorQuery, [], [{ pattern: 'b', type: 'exclude' }]);
    expect(result.adHocFilters).toBeUndefined();
    expect(result.expr).toBe('* | filter !(pattern_match_full("b"))');
  });
});

describe('queryAppliedToEditor', () => {
  const drawerQuery: Query = { refId: 'A', expr: '*', editorMode: QueryEditorMode.Builder };

  it('switches Beta Builder to Code so the applied LogsQL stays visible', () => {
    const query: Query = { ...editorQuery, editorMode: QueryEditorMode.Builder };
    expect(queryAppliedToEditor(query, drawerQuery).editorMode).toBe(QueryEditorMode.Code);
  });

  it('leaves Code mode unchanged', () => {
    const query: Query = { ...editorQuery, editorMode: QueryEditorMode.Code };
    const codeDrawerQuery: Query = { ...drawerQuery, editorMode: QueryEditorMode.Code };
    expect(queryAppliedToEditor(query, codeDrawerQuery)).toBe(codeDrawerQuery);
  });
});
