import { TID } from '../../core/testids';
import type { ShownError } from './read-controller';

/** The error banner for Text mode. `data-kind` is the error kind from `describeError`. */
export function ErrorBanner({ error }: { error: ShownError }) {
  return (
    <div className="banner banner-error" data-testid={TID.textError} data-kind={error.kind}>
      <span className="prose">{error.message}</span>
    </div>
  );
}

/** A small error inside a card, with a Retry button. */
export function InlineError({ error, onRetry }: { error: ShownError; onRetry: () => void }) {
  return (
    <div className="text-inline-error" data-kind={error.kind}>
      <span className="small prose grow">{error.message}</span>
      <button type="button" className="btn" onClick={onRetry}>
        Retry
      </button>
    </div>
  );
}
