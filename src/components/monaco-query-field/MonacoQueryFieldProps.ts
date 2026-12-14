import { HistoryItem } from '@grafana/data';

import { Query } from '../../types';

import { QueryInputHandle } from './queryInput';

export type Props = {
  initialValue: string;
  history: Array<HistoryItem<Query>>;
  placeholder: string;
  readOnly?: boolean;
  onRunQuery: (value: string) => void;
  onBlur: (value: string) => void;
  /** Gets the handle of the mounted editor. A read-only editor does not call it. */
  onInputReady?: (input: QueryInputHandle) => void;
};
