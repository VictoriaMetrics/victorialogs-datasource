import { collapseWhitespace, isSameQuery, isStartQuery, restAfterPrefix } from './queryPrefix';
import {
  ActionRow,
  ExampleGroup,
  ExampleQuery,
  ExampleRow,
  HistoryQuery,
  HistoryRow,
  PanelView,
  SuggestionSection,
} from './types';

export const MAX_HISTORY_ROWS = 5;
export const MAX_EXAMPLE_ROWS = 5;

interface SectionsInput {
  typedText: string;
  isCaretAtEnd: boolean;
  view: PanelView;
  historyQueries: HistoryQuery[];
  exampleGroups: ExampleGroup[];
}

const BACK_SECTION: SuggestionSection = { rows: [{ kind: 'action', label: 'Back', view: 'default' }] };

const toHistoryRows = (queries: HistoryQuery[], matchLength: number): HistoryRow[] => {
  return queries.map((query) => ({ kind: 'history', matchLength, ...query }));
};

const toExampleRows = (examples: ExampleQuery[], matchLength: number): ExampleRow[] => {
  return examples.map((example) => ({ kind: 'example', matchLength, ...example }));
};

const withoutEmptySections = (sections: SuggestionSection[]): SuggestionSection[] => {
  return sections.filter((section) => section.rows.length > 0);
};

const buildAllHistorySections = (historyQueries: HistoryQuery[]): SuggestionSection[] => [
  BACK_SECTION,
  { title: 'All history', rows: toHistoryRows(historyQueries, 0) },
];

const buildAllExamplesSections = (exampleGroups: ExampleGroup[]): SuggestionSection[] => [
  BACK_SECTION,
  ...exampleGroups.map((group) => ({ title: group.title, rows: toExampleRows(group.examples, 0) })),
];

const buildStartSections = ({ typedText, historyQueries, exampleGroups }: SectionsInput): SuggestionSection[] => {
  const isOtherQuery = (query: { text: string }) => !isSameQuery(query.text, typedText);
  const exampleCount = exampleGroups.reduce((count, group) => count + group.examples.length, 0);
  const featuredExamples = exampleGroups[0]?.examples ?? [];

  const actions: ActionRow[] = [];
  if (historyQueries.length > MAX_HISTORY_ROWS) {
    actions.push({ kind: 'action', label: `Show all history (${historyQueries.length})`, view: 'history' });
  }
  actions.push({ kind: 'action', label: `Show all examples (${exampleCount})`, view: 'examples' });

  return withoutEmptySections([
    { title: 'Recent', rows: toHistoryRows(historyQueries.filter(isOtherQuery).slice(0, MAX_HISTORY_ROWS), 0) },
    { title: 'Examples', rows: toExampleRows(featuredExamples.filter(isOtherQuery).slice(0, MAX_EXAMPLE_ROWS), 0) },
    { rows: actions },
  ]);
};

const buildTypedSections = ({ typedText, historyQueries, exampleGroups }: SectionsInput): SuggestionSection[] => {
  const continuesTypedText = (query: { text: string }) => restAfterPrefix(query.text, typedText) !== undefined;
  const matchLength = collapseWhitespace(typedText).length;
  const allExamples = exampleGroups.flatMap((group) => group.examples);

  return withoutEmptySections([
    {
      title: 'Recent',
      rows: toHistoryRows(historyQueries.filter(continuesTypedText).slice(0, MAX_HISTORY_ROWS), matchLength),
    },
    {
      title: 'Examples',
      rows: toExampleRows(allExamples.filter(continuesTypedText).slice(0, MAX_EXAMPLE_ROWS), matchLength),
    },
  ]);
};

/** Returns the sections of the suggestions panel for the current text and the current view */
export const buildSections = (input: SectionsInput): SuggestionSection[] => {
  if (input.view === 'history') {
    return buildAllHistorySections(input.historyQueries);
  }
  if (input.view === 'examples') {
    return buildAllExamplesSections(input.exampleGroups);
  }
  if (isStartQuery(input.typedText)) {
    return buildStartSections(input);
  }
  if (!input.isCaretAtEnd) {
    return [];
  }
  return buildTypedSections(input);
};
