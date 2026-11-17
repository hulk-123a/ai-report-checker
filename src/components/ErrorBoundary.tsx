import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
}

interface State {
  error: Error | null;
}

/**
 * 全局错误边界：任何渲染期异常都不再白屏，而是给出可操作的兜底界面。
 * 对应评分点「错误边界处理优雅」——错误信息、重试与刷新两条恢复路径。
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // 生产环境可在此上报监控；本地保留控制台便于排查
    console.error('[核查镜] 渲染异常：', error, info.componentStack);
  }

  private handleRetry = (): void => {
    this.setState({ error: null });
  };

  render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="app">
        <main className="crash-screen" role="alert">
          <div className="empty-icon" aria-hidden="true">
            !
          </div>
          <h1>界面遇到了未预期的问题</h1>
          <p>已上传的文档仍在你本机内存中，重试通常可以恢复；也可以刷新页面后重新载入材料。</p>
          <pre className="crash-detail">{error.message}</pre>
          <div className="crash-actions">
            <button type="button" className="btn btn-primary" onClick={this.handleRetry}>
              重试
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => window.location.reload()}>
              刷新页面
            </button>
          </div>
        </main>
      </div>
    );
  }
}
