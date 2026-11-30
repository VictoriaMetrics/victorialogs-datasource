import { buildExportRequest } from './exportRequest';

describe('buildExportRequest', () => {
  it('points at the export resource of the datasource with a relative URL that has only the organization', () => {
    const { action } = buildExportRequest({
      datasourceUid: 'vl uid',
      orgId: 2,
      exportQuery: { expr: '*' },
      startMs: 1,
      endMs: 2,
      format: 'jsonl',
    });
    expect(action).toBe('api/datasources/uid/vl%20uid/resources/export/logs?orgId=2');
  });

  it('sends the query, the time range in milliseconds, the format, the interval and the filters as fields', () => {
    const exportQuery = {
      expr: 'error AND "a&b=c" | fields _time, _msg',
      intervalMs: 30000,
      extraFilters: '{"level":"error"}',
      extraStreamFilters: '{app="nginx"}',
    };
    const { fields } = buildExportRequest({ datasourceUid: 'uid', orgId: 2, exportQuery, startMs: 1000, endMs: 2000, format: 'csv' });
    expect(fields).toEqual({
      query: exportQuery.expr,
      start: '1000',
      end: '2000',
      format: 'csv',
      interval_ms: '30000',
      extra_filters: exportQuery.extraFilters,
      extra_stream_filters: exportQuery.extraStreamFilters,
    });
  });

  it('omits the interval and the filters that the query does not have', () => {
    const exportQuery = { expr: '*', extraFilters: '', extraStreamFilters: undefined };
    const { fields } = buildExportRequest({ datasourceUid: 'uid', orgId: 2, exportQuery, startMs: 1, endMs: 2, format: 'jsonl' });
    expect(fields).toEqual({ query: '*', start: '1', end: '2', format: 'jsonl' });
  });
});
