import { Component, type ErrorInfo, type ReactNode } from 'react'

interface Props {
  children: ReactNode
}
interface State {
  error: Error | null
}

/** Catches render errors in a page so the shell (navigation, theme controls) stays usable. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('Page crashed', error, info.componentStack)
  }

  render() {
    if (this.state.error) {
      return (
        <div role="alert" className="mx-auto max-w-2xl rounded-(--radius) border border-negative p-6">
          <h1 className="mb-2 text-2xl">Something went wrong on this page</h1>
          <p className="text-muted-foreground">{this.state.error.message}</p>
          <p className="mt-3 text-sm text-muted-foreground">Pick another section in the sidebar or reload the page.</p>
        </div>
      )
    }
    return this.props.children
  }
}
