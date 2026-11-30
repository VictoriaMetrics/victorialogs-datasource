import { dateTimeFormat, getDefaultTimeRange, PanelData, TimeRange } from '@grafana/data';

const TIME_FORMAT = 'YYYY-MM-DD HH:mm:ss';

/** The range of the last request comes first, so the file has the logs of the period that the panel shows */
export const resolveExportRange = (panelData?: PanelData, timeRange?: TimeRange): TimeRange =>
  panelData?.request?.range ?? timeRange ?? panelData?.timeRange ?? getDefaultTimeRange();

/** Shows the range in the time zone of the request, as the time picker does */
export const formatExportRange = (range: TimeRange, timeZone?: string): string => {
  const from = dateTimeFormat(range.from, { format: TIME_FORMAT, timeZone });
  const to = dateTimeFormat(range.to, { format: TIME_FORMAT, timeZone });
  return `${from} to ${to}`;
};
