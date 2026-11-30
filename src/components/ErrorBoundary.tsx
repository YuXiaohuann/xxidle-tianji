import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props { children: ReactNode }
interface State { error: Error | null }

export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('天机阁页面渲染失败', error, info);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="mx-auto mt-16 max-w-xl rounded-xl border border-danger/35 bg-danger/[0.06] p-5 text-center">
        <div className="text-[15px] font-semibold text-danger">页面渲染失败</div>
        <p className="mt-2 text-[11px] leading-5 text-muted">
          本地数据可能不完整。可以先刷新页面；如果仍然失败，到数据页清空异常数据后重新同步。
        </p>
        <button type="button" className="btn btn-sm btn-primary mt-3" onClick={() => window.location.reload()}>
          刷新页面
        </button>
      </div>
    );
  }
}
