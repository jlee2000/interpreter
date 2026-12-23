import { Component, type ReactNode } from 'react';

export function reloadPage(): void {
  window.location.reload();
}

/** The card shown in place of a screen that crashed, or of the whole app when it cannot start. */
export function ProblemCard({
  title,
  detail,
  onReload = reloadPage,
}: {
  title: string;
  detail: string;
  onReload?: () => void;
}) {
  return (
    <section className="screen app-problem" role="alert">
      <div className="screen-body">
        <div className="card stack-sm">
          <h2>{title}</h2>
          <p className="muted small">{detail}</p>
          <button type="button" className="btn btn-primary" onClick={onReload}>
            Reload
          </button>
        </div>
      </div>
    </section>
  );
}

interface Props {
  children: ReactNode;
  onReload?: () => void;
}

/**
 * Contains a crash to one screen: the other screens and the tab bar keep working.
 * React already reports the caught error to the console, so this logs nothing itself.
 */
export class ScreenBoundary extends Component<Props, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  override render() {
    if (this.state.failed) {
      return (
        <ProblemCard
          title="This screen hit a problem"
          detail="The other screens still work. Reload the app to try this one again."
          onReload={this.props.onReload}
        />
      );
    }
    return this.props.children;
  }
}
