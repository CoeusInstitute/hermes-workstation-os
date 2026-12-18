import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props { name: string; children: ReactNode; /** A floating surface: on failure it simply goes (logged), instead of leaving a panel in the layout. */ quiet?: boolean
  /** A change of this value clears a caught error, so one bad render does not outlive the conversation that caused it, and a quiet surface comes back. */ resetKey?: unknown
  /** Replaces the default panel (the root boundary draws the window buttons, which the window cannot do without). */ fallback?: (error: Error) => ReactNode }
interface State { error: Error | null }

/** Isolates React render errors per column and per Canvas tab so one faulty view never blanks the whole window (A2). */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error(`[ErrorBoundary:${this.props.name}]`, error, info.componentStack)
  }

  componentDidUpdate(prev: Props): void {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null })
  }

  render(): ReactNode {
    if (!this.state.error) return this.props.children
    if (this.props.quiet) return null
    if (this.props.fallback) return this.props.fallback(this.state.error)
    return (
      <div role="alert" className="flex h-full min-h-0 flex-col items-center justify-center gap-3 bg-bg p-6 text-center">
        <p className="text-sm font-medium text-rk">{this.props.name} ran into a rendering error</p>
        <p className="num max-w-md break-words rounded bg-sf2 px-3 py-2 text-xs text-tx2">{this.state.error.message}</p>
        <button type="button" className="btn" onClick={() => this.setState({ error: null })}>Reload {this.props.name}</button>
      </div>
    )
  }
}
