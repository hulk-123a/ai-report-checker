interface Props {
  /** 当前正在做的事（取工作流最新一条），让等待有明确解释而不是无限转圈 */
  label: string;
}

/**
 * 核查进行中的骨架屏：用结构化的占位卡片暗示「马上会出现逐条结论」，
 * 比空白页或纯转圈更能说明系统在做什么，也避免内容出现时的布局跳动。
 */
export function SkeletonMatrix({ label }: Props) {
  return (
    <div className="skeleton-stack" aria-busy="true" aria-live="polite">
      <p className="skeleton-note">{label}</p>
      {[0, 1, 2].map((index) => (
        <div className="skeleton-card" key={index} aria-hidden="true">
          <div className="sk-line w40" />
          <div className="sk-line w90" />
          <div className="sk-line w70" />
        </div>
      ))}
    </div>
  );
}
