import React, { SyntheticEvent } from 'react';

import { SelectableValue } from '@grafana/data';
import { InlineField, Input, Select, Stack, Text } from '@grafana/ui';

import { Options } from '../types';

import { PropsConfigEditor } from './ConfigEditor';
import { getValueFromEventItem } from './utils';

const HTTP_METHOD_OPTIONS: Array<SelectableValue<string>> = [
  { value: 'POST', label: 'POST' },
  { value: 'GET', label: 'GET' },
];

// The backend sends a GET request when the datasource has no httpMethod
const BACKEND_DEFAULT_HTTP_METHOD = 'GET';

export const getDefaultVmuiUrl = (serverUrl = '') => `${serverUrl.replace(/\/$/, '')}/select/vmui/#/`;

export const LogsSettings = (props: PropsConfigEditor) => {
  const { options, onOptionsChange } = props;
  const httpMethod = options.jsonData.httpMethod || BACKEND_DEFAULT_HTTP_METHOD;

  return (
    <Stack direction='column' gap={2}>
      <div>
        <Text variant='h4'>Misc</Text>
      </div>

      <div className='gf-form-group'>
        <div className='gf-form max-width-30'>
          <InlineField
            label='HTTP method'
            labelWidth={28}
            tooltip='With POST, the plugin sends the query args in the request body, so a long query does not exceed the URL limit of a proxy. Select GET if a proxy reads the query args from the URL or does not allow POST requests.'
            interactive={true}
          >
            <Select
              aria-label='HTTP method'
              className='width-25'
              options={HTTP_METHOD_OPTIONS}
              value={HTTP_METHOD_OPTIONS.find((option) => option.value === httpMethod)}
              onChange={onChangeHandler('httpMethod', options, onOptionsChange)}
            />
          </InlineField>
        </div>
        <div className='gf-form max-width-30'>
          <InlineField
            label='Custom query parameters'
            labelWidth={28}
            tooltip='Add Custom parameters to all queries.'
            interactive={true}
          >
            <Input
              className='width-25'
              value={options.jsonData.customQueryParameters}
              onChange={onChangeHandler('customQueryParameters', options, onOptionsChange)}
              spellCheck={false}
              placeholder='Example: max_source_resolution=5m&timeout=10'
            />
          </InlineField>
        </div>
        <div className='gf-form max-width-30'>
          <InlineField
            label='Link on vmui'
            labelWidth={28}
            tooltip={<>The link you want to use when clicking the <code>Run in vmui</code> button</>}
          >
            <Input
              className='width-25'
              value={options.jsonData.vmuiUrl}
              onChange={onChangeHandler('vmuiUrl', options, onOptionsChange)}
              spellCheck={false}
              placeholder={getDefaultVmuiUrl(options.url)}
            />
          </InlineField>
        </div>
      </div>
    </Stack>
  );
};

const onChangeHandler =
  (key: keyof Options, options: PropsConfigEditor['options'], onOptionsChange: PropsConfigEditor['onOptionsChange']) =>
    (eventItem: SyntheticEvent<HTMLInputElement> | SelectableValue<string>) => {
      onOptionsChange({
        ...options,
        jsonData: {
          ...options.jsonData,
          [key]: getValueFromEventItem(eventItem),
        },
      });
    };
