import { Component, type ErrorInfo, type ReactNode } from 'react'
import { t } from './locale'

type Props = {
  children: ReactNode
  /** Try again when the content changes, such as another project or message. */
  resetKey?: unknown
  /** Shown in place of one broken part. The rest of the window keeps working. */
  fallback?: ReactNode
}
type State = { error: Error | null; key: unknown }

/** One bad record must not blank the window, end a call or lose a draft. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null, key: this.props.resetKey }

  static getDerivedStateFromError(error: unknown): Partial<State> {
    return { error: error instanceof Error ? error : new Error(String(error)) }
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey === state.key ? null : { error: null, key: props.resetKey }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    void window.openyak?.reportError(`${error.stack ?? error.message}\n${info.componentStack ?? ''}`)
  }

  render() {
    if (!this.state.error) return this.props.children
    if (this.props.fallback !== undefined) return this.props.fallback
    return (
      <div className="tm-intro" role="alert">
        <p>{t('This view could not be displayed. Your data is saved.', '无法显示此页面，你的数据已保存。')}</p>
        <div className="tm-row">
          <button className="tm-action" onClick={() => this.setState({ error: null })}>{t('Try again', '重试')}</button>
          <button className="tm-link" onClick={() => window.location.reload()}>{t('Reload', '重新加载')}</button>
          <button className="tm-link" onClick={() => void window.openyak?.showLogs()}>{t('Show logs', '查看日志')}</button>
        </div>
      </div>
    )
  }
}
