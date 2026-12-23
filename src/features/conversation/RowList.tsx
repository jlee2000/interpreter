import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { ConversationRow, LanguageCode } from '../../contracts';
import { TID } from '../../core/testids';
import { directionLabel } from './rows';

/** How close to the end counts as "at the latest row", in CSS pixels. */
const END_SLACK = 32;

interface RowListProps {
  rows: ConversationRow[];
  partnerCode: LanguageCode;
  showReadings: boolean;
  /** Shown when there are no rows. */
  empty: ReactNode;
}

/**
 * The scrolling body of the conversation screen. Follows the newest row unless the user has
 * scrolled up, in which case a "Jump to latest" button appears.
 */
export function RowList({ rows, partnerCode, showReadings, empty }: RowListProps) {
  const listRef = useRef<HTMLDivElement>(null);
  const followRef = useRef(true);
  const [awayFromEnd, setAwayFromEnd] = useState(false);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    if (rows.length === 0) {
      followRef.current = true;
      setAwayFromEnd(false);
      return;
    }
    if (followRef.current) list.scrollTop = list.scrollHeight;
  }, [rows]);

  const onScroll = () => {
    const list = listRef.current;
    if (!list) return;
    const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight <= END_SLACK;
    followRef.current = atEnd;
    setAwayFromEnd(!atEnd);
  };

  const jumpToLatest = () => {
    const list = listRef.current;
    followRef.current = true;
    setAwayFromEnd(false);
    if (list) list.scrollTop = list.scrollHeight;
  };

  return (
    <div className="conv-rows-wrap">
      <div
        ref={listRef}
        className="screen-body conv-rows"
        data-testid={TID.convRows}
        role="log"
        aria-live="polite"
        aria-label="Conversation"
        onScroll={onScroll}
      >
        {rows.length === 0
          ? empty
          : rows.map((row) => <Row key={row.id} row={row} partnerCode={partnerCode} showReadings={showReadings} />)}
      </div>
      {awayFromEnd && rows.length > 0 && (
        <button type="button" className="btn conv-jump" onClick={jumpToLatest}>
          Jump to latest
        </button>
      )}
    </div>
  );
}

interface RowProps {
  row: ConversationRow;
  partnerCode: LanguageCode;
  showReadings: boolean;
}

const Row = memo(function Row({ row, partnerCode, showReadings }: RowProps) {
  const toPartner = row.targetLanguage === partnerCode;
  const reading = showReadings && row.reading ? row.reading : null;
  const readingLine = reading ? (
    <p className="conv-row-reading prose" data-testid={TID.convRowReading} lang={`${partnerCode}-Latn`}>
      {reading}
    </p>
  ) : null;

  const classes = ['conv-row', toPartner ? 'conv-row-out' : 'conv-row-in'];
  if (!row.final) classes.push('conv-row-pending');

  return (
    <article
      className={classes.join(' ')}
      data-testid={TID.convRow}
      data-source={row.sourceLanguage}
      data-target={row.targetLanguage}
      data-final={String(row.final)}
      aria-busy={row.final ? undefined : true}
    >
      <span className="conv-row-dir">{directionLabel(row.sourceLanguage, row.targetLanguage)}</span>
      <p className="conv-row-original prose" data-testid={TID.convRowOriginal} lang={row.sourceLanguage}>
        {row.original}
      </p>
      {row.sourceLanguage === partnerCode && readingLine}
      <p className="conv-row-translation prose" data-testid={TID.convRowTranslation} lang={row.targetLanguage}>
        {row.translation}
      </p>
      {row.sourceLanguage !== partnerCode && row.targetLanguage === partnerCode && readingLine}
    </article>
  );
});
