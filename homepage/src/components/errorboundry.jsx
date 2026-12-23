import React from "react";

import { StudioRevisionContext } from "utils/contexts/studio-revision";

export default class ErrorBoundary extends React.Component {
  static contextType = StudioRevisionContext;

  constructor(props) {
    super(props);
    this.state = { error: null, errorInfo: null };
  }

  componentDidMount() {
    this.studioRevision = this.context;
  }

  componentDidUpdate() {
    const changed = this.studioRevision !== this.context;
    this.studioRevision = this.context;
    if (changed && this.state.errorInfo) this.setState({ error: null, errorInfo: null });
  }

  componentDidCatch(error, errorInfo) {
    this.setState({
      error,
      errorInfo,
    });

    if (error || errorInfo) {
      console.error("component error: %s, info: %s", error, errorInfo);
    }
  }

  render() {
    const { error, errorInfo } = this.state;
    if (errorInfo) {
      return (
        <div className="inline-block text-sm bg-rose-100 text-rose-900 dark:bg-rose-900 dark:text-rose-100 rounded-md p-2 m-1">
          <div className="font-medium mb-1">Something went wrong.</div>
          <details className="text-xs font-mono whitespace-pre">
            <summary>{error && error.toString()}</summary>
            {errorInfo.componentStack}
          </details>
        </div>
      );
    }

    const { children } = this.props;
    return children;
  }
}
