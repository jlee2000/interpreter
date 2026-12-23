import { useId, useRef, useState, useSyncExternalStore, type ClipboardEvent, type DragEvent } from 'react';
import type { LanguageConfig, Speaker } from '../../contracts';
import { usePartner, useServices } from '../../core/services';
import { TID } from '../../core/testids';
import { ErrorBanner } from './ErrorBanner';
import { MAX_IMAGES } from './images';
import { isImageFile, type ReadController, type ReadResultView } from './read-controller';

const SPEAKER_LABEL: Record<Speaker, string> = { them: 'Them', me: 'You', unknown: 'Not sure who' };

function hasFiles(data: DataTransfer | null): boolean {
  return Boolean(data && Array.from(data.types ?? []).includes('Files'));
}

/** Image files from a paste or drop, in order. */
function imageFiles(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files = Array.from(data.files ?? []).filter(isImageFile);
  if (files.length > 0) return files;
  return Array.from(data.items ?? [])
    .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
    .map((item) => item.getAsFile())
    .filter((file): file is File => file !== null);
}

interface ReadPanelProps {
  controller: ReadController;
  active: boolean;
  canSubmit: boolean;
  onReplyToThis: () => void;
}

export function ReadPanel({ controller, active, canSubmit, onReplyToThis }: ReadPanelProps) {
  const state = useSyncExternalStore(controller.store.subscribe, controller.store.get);
  const partner = usePartner();
  const { home } = useServices();
  const inputId = useId();
  const [dragOver, setDragOver] = useState(false);
  const dragDepth = useRef(0);

  const text = state.text.trim();
  const hasImages = state.images.length > 0;
  const hasInput = Boolean(text) || hasImages;
  const submitDisabled = !canSubmit || state.busy || state.preparing > 0 || !hasInput;

  const onPaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const files = imageFiles(event.clipboardData);
    if (files.length === 0) return; // plain text pastes into the textarea as usual
    event.preventDefault();
    void controller.addFiles(files);
  };

  const onDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    dragDepth.current += 1;
    setDragOver(true);
  };
  const onDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!hasFiles(event.dataTransfer)) return;
    event.preventDefault();
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
    setDragOver(true);
  };
  const onDragLeave = () => {
    dragDepth.current = Math.max(0, dragDepth.current - 1);
    if (dragDepth.current === 0) setDragOver(false);
  };
  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    dragDepth.current = 0;
    setDragOver(false);
    if (!hasFiles(event.dataTransfer)) return; // dropped text goes into the textarea as usual
    event.preventDefault();
    void controller.addFiles(Array.from(event.dataTransfer.files ?? []));
  };

  return (
    <div className="stack" onPaste={onPaste}>
      <div
        className="card stack-sm text-dropzone"
        data-testid={TID.readDropzone}
        data-dragover={dragOver ? 'true' : undefined}
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        <label htmlFor={inputId} className="label">
          Messages to read
        </label>
        <textarea
          id={inputId}
          className="textarea"
          data-testid={TID.readInput}
          rows={5}
          value={state.text}
          placeholder={`Paste messages in ${partner.name} or ${home.name}, or add screenshots`}
          onChange={(event) => controller.setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !submitDisabled) {
              event.preventDefault();
              void controller.submit();
            }
          }}
        />
        <div className="row-wrap">
          <button type="button" className="btn" data-testid={TID.readPaste} onClick={() => void controller.paste()}>
            Paste
          </button>
          <label className="btn text-file-label">
            <input
              type="file"
              accept="image/*"
              multiple
              className="sr-only"
              data-testid={TID.readFile}
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = '';
                void controller.addFiles(files);
              }}
            />
            Add screenshots
          </label>
        </div>
        <p className="tiny muted text-drop-hint">Or drop screenshots here. Up to {MAX_IMAGES}.</p>

        {hasImages && (
          <ul className="text-thumbs" data-testid={TID.readImages} aria-label="Screenshots to read">
            {state.images.map((image, index) => (
              <li key={image.id} className="text-thumb" data-testid={TID.readImage}>
                {image.thumbnail ? (
                  <img src={image.thumbnail} alt={`Screenshot ${index + 1}`} />
                ) : (
                  <span className="text-thumb-placeholder">{index + 1}</span>
                )}
                <button
                  type="button"
                  className="text-thumb-remove"
                  data-testid={TID.readImageRemove}
                  aria-label={`Remove screenshot ${index + 1}`}
                  onClick={() => controller.removeImage(image.id)}
                >
                  <span aria-hidden="true">×</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {state.preparing > 0 && (
          <p className="row small muted" role="status">
            <span className="spinner" aria-hidden="true" />
            Preparing screenshots…
          </p>
        )}
        {state.notice && (
          <p className="banner banner-warn" role="status">
            <span className="prose">{state.notice}</span>
          </p>
        )}
        {hasImages && text && (
          <p className="small muted text-ignored-note">
            Only the screenshots will be read. The text above is ignored while screenshots are added.
          </p>
        )}
      </div>

      <div className="row">
        <button
          type="button"
          className="btn btn-primary grow"
          data-testid={TID.readSubmit}
          disabled={submitDisabled}
          onClick={() => void controller.submit()}
        >
          Translate
        </button>
        {(hasInput || state.result) && (
          <button type="button" className="btn" data-testid={TID.readClear} onClick={() => controller.clear()}>
            Clear
          </button>
        )}
      </div>

      <div className="stack-sm" aria-live="polite">
        {state.busy && (
          <div className="card row text-busy" data-testid={TID.readBusy}>
            <span className="spinner" aria-hidden="true" />
            <span className="grow">Reading…</span>
            <button type="button" className="btn" onClick={() => controller.cancel()}>
              Cancel
            </button>
          </div>
        )}
        {active && state.error && <ErrorBanner error={state.error} />}
      </div>

      {state.result && (
        <ReadResultSection
          result={state.result}
          home={home}
          onOpen={controller.openExplain}
          onReplyToThis={onReplyToThis}
        />
      )}
    </div>
  );
}

function ReadResultSection({
  result,
  home,
  onOpen,
  onReplyToThis,
}: {
  result: ReadResultView;
  home: LanguageConfig;
  onOpen: (index: number) => void;
  onReplyToThis: () => void;
}) {
  const { gist, messages } = result.data;
  return (
    <div className="stack" data-testid={TID.readResult}>
      <div className="card stack-sm text-gist">
        <p className="label">Gist</p>
        <p className="prose" lang={home.code} data-testid={TID.readGist}>
          {gist}
        </p>
      </div>

      {messages.length > 0 ? (
        <>
          <ol className="text-thread" aria-label="Messages">
            {messages.map((message, index) => (
              <li key={index} className="text-msg" data-side={message.speaker}>
                <button
                  type="button"
                  className="text-bubble"
                  data-testid={TID.readMessage}
                  data-speaker={message.speaker}
                  onClick={() => onOpen(index)}
                >
                  <span className="tiny muted text-msg-who">{SPEAKER_LABEL[message.speaker]}</span>
                  <span className="prose text-msg-original" lang={result.partner.code} data-testid={TID.readMessageOriginal}>
                    {message.original}
                  </span>
                  <span className="prose text-msg-english" lang={home.code} data-testid={TID.readMessageEnglish}>
                    {message.english}
                  </span>
                  {message.note && (
                    <span className="prose text-msg-note" lang={home.code} data-testid={TID.readMessageNote}>
                      <span className="text-msg-note-label">Note: </span>
                      {message.note}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ol>
          <p className="tiny muted">Tap a message for a word-by-word explanation.</p>
        </>
      ) : (
        <p className="muted small">No messages were found.</p>
      )}

      <button type="button" className="btn btn-block" data-testid={TID.readReplyToThis} onClick={onReplyToThis}>
        Reply to this
      </button>
    </div>
  );
}
