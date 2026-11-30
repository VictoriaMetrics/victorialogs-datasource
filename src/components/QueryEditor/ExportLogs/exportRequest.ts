import { EXPORT_LOGS_RESOURCE } from './constants';
import { ExportFormat, ExportQuery } from './types';

interface ExportRequestParams {
  datasourceUid: string;
  orgId: number;
  exportQuery: ExportQuery;
  startMs: number;
  endMs: number;
  format: ExportFormat;
}

/** The form that the browser posts to the export resource */
export interface ExportRequest {
  action: string;
  fields: Record<string, string>;
}

/**
 * The export goes in the body of a POST, so a long query does not exceed the URL limit of a proxy in front of Grafana.
 * The action is relative, so the browser resolves it against the base URL of Grafana, which can have a sub-path.
 * The orgId makes Grafana find the datasource in the organization of this page when a different tab changed the organization
 */
export const buildExportRequest = ({
  datasourceUid,
  orgId,
  exportQuery,
  startMs,
  endMs,
  format,
}: ExportRequestParams): ExportRequest => {
  const fields: Record<string, string> = {
    query: exportQuery.expr,
    start: String(startMs),
    end: String(endMs),
    format,
  };
  if (exportQuery.intervalMs !== undefined) {
    fields.interval_ms = String(exportQuery.intervalMs);
  }
  if (exportQuery.extraFilters) {
    fields.extra_filters = exportQuery.extraFilters;
  }
  if (exportQuery.extraStreamFilters) {
    fields.extra_stream_filters = exportQuery.extraStreamFilters;
  }
  const resourcesUrl = `api/datasources/uid/${encodeURIComponent(datasourceUid)}/resources`;
  return { action: `${resourcesUrl}/${EXPORT_LOGS_RESOURCE}?orgId=${orgId}`, fields };
};
