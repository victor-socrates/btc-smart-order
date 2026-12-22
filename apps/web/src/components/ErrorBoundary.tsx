import { Component, type ErrorInfo, type ReactNode } from 'react';
import { RotateCcw, TriangleAlert } from 'lucide-react';

interface Props {
  children: ReactNode;
  /** 该值变化时自动清掉错误状态（切周期、切视图），避免一次异常把整块永久卡住 */
  resetKey?: unknown;
  /** 出错提示的标题，按视图区分 */
  title?: string;
}

interface State {
  error: Error | null;
}

/**
 * 单块视图兜底：某个组件渲染抛错时只把这一块换成提示 + 重新加载，
 * 不再让 React 把整棵 DOM 卸载成白屏。
 */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;

    return (
      <div className="error-boundary" role="alert">
        <p className="error-boundary-title">
          <TriangleAlert className="ui-icon" size={15} />
          {this.props.title ?? '当前视图渲染失败'}
        </p>
        <p className="error-boundary-desc">
          {error.message || '未知错误'}。可以切换周期或视图重试，或点击重新加载。
        </p>
        <button type="button" onClick={() => window.location.reload()}>
          <RotateCcw className="ui-icon" size={13} />
          重新加载
        </button>
      </div>
    );
  }
}
