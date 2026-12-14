import { css } from '@emotion/css';
import React, { RefObject, useLayoutEffect } from 'react';

import { GrafanaTheme2 } from '@grafana/data';
import { useStyles2 } from '@grafana/ui';

import { FloatingDropdown } from '../TemplateBuilder/FloatingDropdown';
import { KeyboardHintsBar } from '../TemplateBuilder/KeyboardHintsBar';
import { useFloatingDropdown } from '../TemplateBuilder/hooks/useFloatingDropdown';
import { Hint } from '../TemplateBuilder/keyboardHints';

import { SuggestionRow } from './SuggestionRow';
import { SuggestionRow as Row, SuggestionSection } from './types';

interface Props {
  anchor: HTMLElement;
  sections: SuggestionSection[];
  activeRow?: Row;
  hints: Hint[];
  /** Without the limit the panel is as high as the free space near the anchor allows */
  maxHeightPx?: number;
  listRef: RefObject<HTMLDivElement | null>;
  onPick: (row: Row) => void;
}

const PANEL_OFFSET_PX = 4;

// A click on the panel must not move the focus out of the query editor
const keepEditorFocus = (event: React.MouseEvent) => event.preventDefault();

export const QuerySuggestionsPanel: React.FC<Props> = ({
  anchor,
  sections,
  activeRow,
  hints,
  maxHeightPx,
  listRef,
  onPick,
}) => {
  const styles = useStyles2(getStyles);
  const { refs, floatingStyles, isPositioned } = useFloatingDropdown({
    open: true,
    offsetPx: PANEL_OFFSET_PX,
    maxHeight: maxHeightPx,
    matchReferenceWidth: true,
  });

  useLayoutEffect(() => {
    refs.setReference(anchor);
  }, [refs, anchor]);

  // Before the first position is known the panel is in the top left corner of the page
  const panelStyles: React.CSSProperties = { ...floatingStyles, visibility: isPositioned ? 'visible' : 'hidden' };

  return (
    <FloatingDropdown floatingRef={refs.setFloating} floatingStyles={panelStyles} className={styles.panel}>
      <div className={styles.content} onMouseDown={keepEditorFocus}>
        <div ref={listRef} role='listbox' className={styles.list}>
          {sections.map((section, sectionIndex) => (
            <div key={section.title ?? sectionIndex} className={styles.section}>
              {section.title && <div className={styles.sectionTitle}>{section.title}</div>}
              {section.rows.map((row, rowIndex) => (
                <SuggestionRow key={rowIndex} row={row} isActive={row === activeRow} onPick={onPick} />
              ))}
            </div>
          ))}
        </div>
        <KeyboardHintsBar hints={hints} />
      </div>
    </FloatingDropdown>
  );
};

const getStyles = (theme: GrafanaTheme2) => ({
  panel: css({
    display: 'flex',
    flexDirection: 'column',
    overflow: 'hidden',
    backgroundColor: theme.colors.background.primary,
    border: `1px solid ${theme.colors.border.medium}`,
    borderRadius: theme.shape.radius.default,
    boxShadow: theme.shadows.z2,
  }),
  content: css({
    display: 'flex',
    flexDirection: 'column',
    flex: 1,
    minHeight: 0,
  }),
  list: css({
    flex: 1,
    minHeight: 0,
    overflowY: 'auto',
    padding: theme.spacing(0.5, 0),
  }),
  section: css({
    '& + &': {
      borderTop: `1px solid ${theme.colors.border.weak}`,
      marginTop: theme.spacing(0.5),
      paddingTop: theme.spacing(0.5),
    },
  }),
  sectionTitle: css({
    padding: theme.spacing(0.5, 1.5),
    fontSize: theme.typography.bodySmall.fontSize,
    fontWeight: theme.typography.fontWeightMedium,
    color: theme.colors.text.secondary,
  }),
});
