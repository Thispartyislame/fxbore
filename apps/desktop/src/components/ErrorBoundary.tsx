import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  /** Put the editor back to a state it can show (an empty canvas), before trying again. */
  onRecover(): void;
}

/**
 * The last safety net: if something on screen breaks (for example a damaged patch got past the file checks),
 * show a plain message with a way back, instead of a blank window.
 */
export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('FXCore Studio stopped drawing the editor:', error, info.componentStack);
  }

  override render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div className="crash" role="alert" data-testid="crash">
        <h1>Something went wrong</h1>
        <p>The editor couldn&rsquo;t show this patch. It may be damaged. Your saved files are not changed.</p>
        <p>Start again with an empty canvas, then open another patch or an example pedal.</p>
        <div className="crash-actions">
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              this.props.onRecover();
              this.setState({ error: null });
            }}
            data-testid="crash-recover"
          >
            Start with an empty canvas
          </button>
        </div>
        <details>
          <summary>Details for experts</summary>
          <pre>{error.message}</pre>
        </details>
      </div>
    );
  }
}
