import type { ConversationRow, HistoryEntry, LanguageCode, ThreadMessage } from '../../contracts';
import { directionLabel, formatClock, registerLabel, speakerLabel } from './format';

interface EntryViewProps {
  entry: HistoryEntry;
  home: LanguageCode;
  partner: LanguageCode;
}

/** One saved entry, rendered for reading back. */
export function EntryView({ entry, home, partner }: EntryViewProps) {
  switch (entry.type) {
    case 'row':
      return <RowView row={entry.row} home={home} />;
    case 'read':
      return (
        <article className="card stack-sm history-entry">
          <p className="label">Read · {entry.input === 'screenshots' ? 'screenshots' : 'pasted text'}</p>
          <p className="prose history-gist">{entry.result.gist}</p>
          {entry.result.messages.length > 0 && (
            <ol className="history-messages">
              {entry.result.messages.map((message, index) => (
                <MessageView key={index} message={message} partner={partner} />
              ))}
            </ol>
          )}
        </article>
      );
    case 'reply':
      return (
        <article className="card stack-sm history-entry">
          <p className="label">Reply · {registerLabel(entry.register)}</p>
          <div className="history-field">
            <p className="label">English</p>
            <p className="prose" lang={home}>
              {entry.english}
            </p>
          </div>
          <div className="history-field">
            <p className="label">Reply</p>
            <p className="prose history-strong" lang={partner}>
              {entry.reply}
            </p>
            {entry.reading && <p className="prose muted small">{entry.reading}</p>}
          </div>
          {entry.backTranslation && (
            <div className="history-field">
              <p className="label">Back-translation</p>
              <p className="prose muted" lang={home}>
                {entry.backTranslation}
              </p>
            </div>
          )}
        </article>
      );
  }
}

function RowView({ row, home }: { row: ConversationRow; home: LanguageCode }) {
  // The reading belongs under whichever side is in the partner language.
  const reading = row.reading ? <p className="prose muted small">{row.reading}</p> : null;
  const readingUnderOriginal = row.sourceLanguage !== home;
  return (
    <article className="card stack-sm history-entry">
      <div className="row spread">
        <span className="chip chip-accent">{directionLabel(row.sourceLanguage, row.targetLanguage)}</span>
        <span className="muted tiny">{formatClock(row.at)}</span>
      </div>
      <div className="history-field">
        <span className="sr-only">Original: </span>
        <p className="prose" lang={row.sourceLanguage}>
          {row.original}
        </p>
        {readingUnderOriginal && reading}
      </div>
      <div className="history-field">
        <span className="sr-only">Translation: </span>
        <p className="prose history-strong" lang={row.targetLanguage}>
          {row.translation}
        </p>
        {!readingUnderOriginal && reading}
      </div>
    </article>
  );
}

function MessageView({ message, partner }: { message: ThreadMessage; partner: LanguageCode }) {
  // A message already in English comes back with `english` equal to `original`.
  const originalLang = message.original === message.english ? undefined : partner;
  return (
    <li className={`stack-sm history-message history-message-${message.speaker}`}>
      <p className="label">{speakerLabel(message.speaker)}</p>
      <p className="prose" lang={originalLang}>
        {message.original}
      </p>
      {message.english !== message.original && <p className="prose muted">{message.english}</p>}
      {message.note && <p className="prose small history-note">Note: {message.note}</p>}
    </li>
  );
}
