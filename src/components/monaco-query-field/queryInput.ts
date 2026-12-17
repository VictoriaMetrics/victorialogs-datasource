export interface QueryInputState {
  text: string;
  isCaretAtEnd: boolean;
  isCaretOnLastLine: boolean;
  isFocused: boolean;
}

export interface GhostText {
  /** The editor shows the ghost text only while it holds this text */
  afterText: string;
  ghostText: string;
}

/** The part of the query editor that the query suggestions use */
export interface QueryInputHandle {
  /** The element that the suggestions panel is attached to */
  anchor: HTMLElement;
  getState: () => QueryInputState;
  /** Returns the function that stops the subscription */
  subscribe: (onChange: (state: QueryInputState) => void) => () => void;
  /** The handler gets Shift+Enter and the arrow, Enter, Tab and Escape keys without modifiers. When it returns true, the editor skips the key. */
  setKeyHandler: (handleKey: (event: KeyboardEvent) => boolean) => void;
  showGhostText: (ghost: GhostText) => void;
  replaceText: (text: string) => void;
  /** Runs the query that the editor holds */
  runQuery: () => void;
}
