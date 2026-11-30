import { css } from '@emotion/css';
import React, { useMemo, useState } from 'react';

import { PanelData, TimeRange } from '@grafana/data';
import { config } from '@grafana/runtime';
import { Alert, Button, Field, Modal, RadioButtonGroup, Stack } from '@grafana/ui';

import { VictoriaLogsDatasource } from '../../../datasource';
import { Query } from '../../../types';

import { ReadOnlyField } from './ReadOnlyField';
import { DEFAULT_EXPORT_FORMAT, FORMAT_OPTIONS } from './constants';
import { resolveExportQuery } from './exportQuery';
import { resolveExportRange } from './exportRange';
import { buildExportRequest } from './exportRequest';
import { ExportFormat } from './types';
import { useUnmetCsvExport } from './useUnmetCsvExport';

const TIME_FORMAT = 'YYYY-MM-DD HH:mm:ss';
const CSV_FORMAT: ExportFormat = 'csv';

// The Alert of @grafana/ui scrolls its text when the text overflows, and the vertical padding
// that Grafana gives to a code element can overflow the last line
const alertCodeClass = css({ paddingTop: 0, paddingBottom: 0 });

interface Props {
  datasource: VictoriaLogsDatasource;
  query: Query;
  panelData?: PanelData;
  timeRange?: TimeRange;
  onClose: () => void;
}

export const ExportLogsModal: React.FC<Props> = ({ datasource, query, panelData, timeRange, onClose }) => {
  const [format, setFormat] = useState<ExportFormat>(DEFAULT_EXPORT_FORMAT);
  const [range] = useState(() => resolveExportRange(panelData, timeRange));
  const unmetCsvExport = useUnmetCsvExport(datasource);
  const exportQuery = useMemo(() => resolveExportQuery(datasource, query, panelData), [datasource, query, panelData]);

  const exportRequest = buildExportRequest({
    datasourceUid: datasource.uid,
    orgId: config.bootData.user.orgId,
    exportQuery,
    startMs: range.from.valueOf(),
    endMs: range.to.valueOf(),
    format,
  });
  const formatDescription = unmetCsvExport
    ? `The CSV format needs VictoriaLogs ${unmetCsvExport.minVersion} or newer.`
    : undefined;
  // The browser cancels the submit of a form that left the document, so the modal closes after the submit event
  const closeAfterSubmit = () => window.setTimeout(onClose);

  return (
    <Modal title='Download logs' isOpen onDismiss={onClose}>
      <Stack direction='column' gap={2}>
        <Alert title='The line limit does not apply to the download' severity='info' bottomSpacing={0}>
          The file contains every log that matches the query in the time range. VictoriaLogs does not sort the logs.
          To sort them, add <code className={alertCodeClass}>| sort by (_time)</code> to the query.
        </Alert>
        <Field label='Format' description={formatDescription}>
          <RadioButtonGroup
            options={FORMAT_OPTIONS}
            value={format}
            onChange={setFormat}
            disabledOptions={unmetCsvExport ? [CSV_FORMAT] : []}
          />
        </Field>
        <ReadOnlyField label='Time range' value={`${range.from.format(TIME_FORMAT)} to ${range.to.format(TIME_FORMAT)}`} />
        <ReadOnlyField label='Query' value={exportQuery.expr} />
        {exportQuery.extraStreamFilters && (
          <ReadOnlyField label='Stream filters' value={exportQuery.extraStreamFilters} />
        )}
        {exportQuery.extraFilters && <ReadOnlyField label='Filters' value={exportQuery.extraFilters} />}
        <form method='post' action={exportRequest.action} target='_blank' onSubmit={closeAfterSubmit}>
          {Object.entries(exportRequest.fields).map(([name, value]) => (
            <input key={name} type='hidden' name={name} value={value} />
          ))}
          <Stack justifyContent='flex-end' gap={1}>
            <Button variant='secondary' onClick={onClose}>
              Cancel
            </Button>
            <Button type='submit' variant='primary' icon='download-alt'>
              Download
            </Button>
          </Stack>
        </form>
      </Stack>
    </Modal>
  );
};
