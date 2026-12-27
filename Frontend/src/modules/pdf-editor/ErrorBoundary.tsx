import { Component, type ErrorInfo, type ReactNode } from 'react'

type Props = { children: ReactNode }
type State = { error: Error | null }

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State { return { error } }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('PDF editor crashed', error, info.componentStack)
  }

  render() {
    if (!this.state.error) return this.props.children
    return <main role="alert" className="fatal-error">
      <h1>PDF editor needs to restart</h1>
      <p>{this.state.error.message || 'An unexpected error occurred while rendering this document.'}</p>
      <button className="button primary" onClick={() => window.location.reload()}>Reload editor</button>
    </main>
  }
}
