import { Component, type ReactNode } from 'react';

/** A rendering error shows a calm message instead of a blank page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  override state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  override render() {
    if (!this.state.error) return this.props.children;
    return (
      <main className="page" role="alert">
        <h1 className="lede small-lede">Something went wrong.</h1>
        <p className="muted">The ledger itself is unaffected. {this.state.error.message}</p>
        <p><a href="#/" onClick={() => this.setState({ error: null })}>Back to the market</a></p>
      </main>
    );
  }
}
