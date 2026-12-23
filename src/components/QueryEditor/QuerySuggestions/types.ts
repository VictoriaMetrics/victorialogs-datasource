export type PanelView = 'default' | 'history' | 'examples';

export interface HistoryQuery {
  text: string;
  timestampMs: number;
}

export interface ExampleQuery {
  text: string;
  description: string;
}

export interface ExampleGroup {
  title: string;
  examples: ExampleQuery[];
}

interface QueryRowBase {
  text: string;
  /** Length of the typed part at the start of the text with collapsed whitespace */
  matchLength: number;
}

export interface HistoryRow extends QueryRowBase {
  kind: 'history';
  timestampMs: number;
}

export interface ExampleRow extends QueryRowBase {
  kind: 'example';
  description: string;
}

export interface ActionRow {
  kind: 'action';
  label: string;
  view: PanelView;
}

export type QueryRow = HistoryRow | ExampleRow;
export type SuggestionRow = QueryRow | ActionRow;

export interface SuggestionSection {
  title?: string;
  rows: SuggestionRow[];
}
