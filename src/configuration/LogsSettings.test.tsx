import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import React from 'react';

import { PropsConfigEditor } from './ConfigEditor';
import { LogsSettings } from './LogsSettings';

const renderSettings = (jsonData: PropsConfigEditor['options']['jsonData']) => {
  const onOptionsChange = jest.fn();
  const options = { url: 'http://vl:9428', jsonData } as PropsConfigEditor['options'];
  render(<LogsSettings options={options} onOptionsChange={onOptionsChange} />);
  return onOptionsChange;
};

describe('LogsSettings HTTP method', () => {
  it('shows GET for a datasource without the setting, as the backend uses GET', () => {
    renderSettings({});

    expect(screen.getByText('GET')).toBeInTheDocument();
    expect(screen.queryByText('POST')).not.toBeInTheDocument();
  });

  it('shows the saved method', () => {
    renderSettings({ httpMethod: 'POST' });

    expect(screen.getByText('POST')).toBeInTheDocument();
  });

  it('saves the selected method', async () => {
    const onOptionsChange = renderSettings({});

    fireEvent.keyDown(screen.getByLabelText('HTTP method'), { key: 'ArrowDown' });
    fireEvent.click(await screen.findByText('POST'));

    expect(onOptionsChange).toHaveBeenCalledWith(
      expect.objectContaining({ jsonData: { httpMethod: 'POST' } })
    );
  });

  it('does not set the method when a different field changes', () => {
    const onOptionsChange = renderSettings({});

    fireEvent.change(screen.getByPlaceholderText(/max_source_resolution/), { target: { value: 'tenant=1' } });

    expect(onOptionsChange).toHaveBeenCalledWith(
      expect.objectContaining({ jsonData: { customQueryParameters: 'tenant=1' } })
    );
  });
});
