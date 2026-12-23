import React, { useState } from 'react';

import { QueryEditorProps } from '@grafana/data';

import { VictoriaLogsDatasource } from '../../datasource';
import { Options, Query } from '../../types';
import { MonacoQueryFieldWrapper } from '../monaco-query-field/MonacoQueryFieldWrapper';
import { QueryInputHandle } from '../monaco-query-field/queryInput';

import { QuerySuggestions } from './QuerySuggestions/QuerySuggestions';

export interface QueryFieldProps extends QueryEditorProps<VictoriaLogsDatasource, Query, Options> {
  'data-testid'?: string;
}

const QueryField: React.FC<QueryFieldProps> = (
  {
    query,
    datasource,
    history,
    data,
    onRunQuery,
    onChange,
    'data-testid': dataTestId
  }) => {
  const [queryInput, setQueryInput] = useState<QueryInputHandle>();

  const onChangeQuery = (value: string) => {
    onChange && onChange({ ...query, expr: value });
  };

  return (
    <>
      <div
        className='gf-form-inline gf-form-inline--xs-view-flex-column flex-grow-1'
        data-testid={dataTestId}
      >
        <div className='gf-form--grow flex-shrink-1 min-width-15'>
          <MonacoQueryFieldWrapper
            runQueryOnBlur={false}
            history={history ?? []}
            onChange={onChangeQuery}
            onRunQuery={onRunQuery}
            initialValue={query.expr ?? ''}
            placeholder='Enter a LogsQL query…'
            onInputReady={setQueryInput}
          />
          {queryInput && (
            <QuerySuggestions
              input={queryInput}
              datasourceType={datasource.type}
              history={history}
              panelData={data}
            />
          )}
        </div>
      </div>
    </>
  );
};

export default QueryField;
