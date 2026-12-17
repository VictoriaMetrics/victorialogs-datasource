import { DEFAULT_QUERY_EXPR } from '../constants';

const WHITESPACE_RUN = /\s+/g;
const WHITESPACE_CHAR = /\s/;

export const collapseWhitespace = (text: string): string => text.replace(WHITESPACE_RUN, ' ');

/** The editor opens with the default query, so the default query counts as no query */
export const isStartQuery = (text: string): boolean => {
  const query = text.trim();
  return query === '' || query === DEFAULT_QUERY_EXPR;
};

export const isSameQuery = (first: string, second: string): boolean => {
  return collapseWhitespace(first).trim() === collapseWhitespace(second).trim();
};

const skipWhitespace = (text: string, start: number): number => {
  let index = start;
  while (index < text.length && WHITESPACE_CHAR.test(text[index])) {
    index += 1;
  }
  return index;
};

/**
 * Returns the part of `text` after the typed prefix, or undefined when `text` does not continue `typedText`.
 * A run of spaces and line breaks in one string matches any such run in the other string.
 */
export const restAfterPrefix = (text: string, typedText: string): string | undefined => {
  let textIndex = 0;
  let typedIndex = 0;

  while (typedIndex < typedText.length) {
    if (textIndex >= text.length) {
      return undefined;
    }
    const areBothWhitespace = WHITESPACE_CHAR.test(text[textIndex]) && WHITESPACE_CHAR.test(typedText[typedIndex]);
    if (areBothWhitespace) {
      textIndex = skipWhitespace(text, textIndex);
      typedIndex = skipWhitespace(typedText, typedIndex);
      continue;
    }
    if (text[textIndex] !== typedText[typedIndex]) {
      return undefined;
    }
    textIndex += 1;
    typedIndex += 1;
  }

  return text.slice(textIndex) || undefined;
};
