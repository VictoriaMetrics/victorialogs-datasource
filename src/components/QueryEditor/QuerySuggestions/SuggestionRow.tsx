import { css, cx } from '@emotion/css';
import React from 'react';

import { dateTimeFormatTimeAgo, GrafanaTheme2 } from '@grafana/data';
import { Icon, IconName, useStyles2 } from '@grafana/ui';

import { collapseWhitespace } from './queryPrefix';
import { PanelView, QueryRow, SuggestionRow as Row } from './types';

interface Props {
  row: Row;
  isActive: boolean;
  onPick: (row: Row) => void;
}

const QUERY_ICONS: Record<QueryRow['kind'], IconName> = { history: 'history', example: 'book-open' };
const BACK_VIEW: PanelView = 'default';

const getRowNote = (row: QueryRow): string => {
  return row.kind === 'history' ? dateTimeFormatTimeAgo(row.timestampMs) : row.description;
};

export const SuggestionRow: React.FC<Props> = ({ row, isActive, onPick }) => {
  const styles = useStyles2(getStyles);
  const rowProps = {
    role: 'option',
    'aria-selected': isActive,
    'data-option-item': true,
    onClick: () => onPick(row),
  };

  if (row.kind === 'action') {
    return (
      <div {...rowProps} className={cx(styles.row, styles.action, isActive && styles.active)}>
        {row.view === BACK_VIEW && <Icon name='arrow-left' size='sm' />}
        {row.label}
      </div>
    );
  }

  const queryText = collapseWhitespace(row.text);
  const typedPart = queryText.slice(0, row.matchLength);
  const restPart = queryText.slice(row.matchLength);

  return (
    <div {...rowProps} className={cx(styles.row, isActive && styles.active)}>
      <Icon name={QUERY_ICONS[row.kind]} size='sm' className={styles.icon} />
      <span className={styles.query}>
        <span className={styles.typedPart}>{typedPart}</span>
        <span className={cx(row.matchLength > 0 && styles.restPart)}>{restPart}</span>
      </span>
      <span className={styles.note}>{getRowNote(row)}</span>
    </div>
  );
};

const getStyles = (theme: GrafanaTheme2) => ({
  row: css({
    display: 'flex',
    alignItems: 'center',
    gap: theme.spacing(1),
    padding: theme.spacing(0.5, 1.5),
    cursor: 'pointer',
    fontSize: theme.typography.bodySmall.fontSize,
    '&:hover': {
      backgroundColor: theme.colors.action.hover,
    },
  }),
  active: css({
    backgroundColor: theme.colors.action.selected,
    backgroundImage: theme.colors.gradients.brandVertical,
    backgroundSize: '2px 100%',
    backgroundRepeat: 'no-repeat',
  }),
  action: css({
    color: theme.colors.text.link,
  }),
  icon: css({
    flexShrink: 0,
    color: theme.colors.text.secondary,
  }),
  query: css({
    flex: 1,
    minWidth: 0,
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    fontFamily: theme.typography.fontFamilyMonospace,
    color: theme.colors.text.primary,
  }),
  typedPart: css({
    color: theme.colors.text.secondary,
  }),
  restPart: css({
    fontWeight: theme.typography.fontWeightBold,
  }),
  note: css({
    flexShrink: 1,
    maxWidth: '45%',
    overflow: 'hidden',
    textOverflow: 'ellipsis',
    whiteSpace: 'nowrap',
    color: theme.colors.text.secondary,
  }),
});
