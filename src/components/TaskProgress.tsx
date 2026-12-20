import {
  Ban,
  Check,
  Circle,
  CircleAlert,
  CircleDashed,
  Clock3,
  Copy,
  FileCheck2,
  Pause,
  Play,
  RotateCcw,
  TerminalSquare,
  X
} from 'lucide-react';
import { useState } from 'react';
import { useWorkspace } from '../state/WorkspaceContext';
import type { TaskRun, ToolCallStatus } from '../types';
import { IconButton } from './IconButton';
import { Modal } from './Modal';

function localizeIssue(task: TaskRun): {
  title: string;
  reason: string;
  impact: string;
  suggestions: string[];
} {
  const raw = (task.stopReason || '').trim();
  const code = (task.failureCode || '').toLowerCase();
  const lowered = raw.toLowerCase();

  if (task.status === 'PAUSED' && (code === 'budget' || lowered.includes('budget'))) {
    return {
      title: '任务因预算上限暂停',
      reason: raw ? `已达到词元或步数预算上限（${raw}）。` : '已达到当前任务的词元或步数预算上限。',
      impact: '原始项目文件安全未受改动，已完成步骤保存在隔离任务副本中。',
      suggestions: ['检查当前任务步骤与上下文范围', '确认无误后点击“继续任务”恢复执行或调整目标']
    };
  }
  if (task.status === 'PAUSED') {
    return {
      title: '任务已暂停',
      reason: raw ? `任务已暂停（${raw}）。` : '任务状态已保留，继续后将从当前步骤恢复。',
      impact: '原始项目文件安全未受影响，隔离副本状态已保留。',
      suggestions: ['点击“继续任务”从当前检查点恢复', '如需放弃当前修改，可执行“回滚任务”']
    };
  }
  if (
    task.status === 'WAITING_USER' &&
    (code === 'model' || lowered.includes('model') || lowered.includes('unavailable'))
  ) {
    return {
      title: '模型服务暂不可用，等待确认',
      reason: raw
        ? `外部模型服务暂时不可用或超时（${raw}）。`
        : '外部模型服务暂时不可用，当前任务已暂停等待重试。',
      impact: '原始项目文件未被修改，已记录的上下文和任务快照完好。',
      suggestions: ['稍后点击“继续任务”重试本次步骤', '检查模型网关连通性或切换至本地演示模式']
    };
  }
  if (task.status === 'WAITING_USER') {
    return {
      title: '任务等待你的补充确认',
      reason: raw || '任务需要你的补充信息后才能继续执行。',
      impact: '原始项目文件安全未受改动，等待确认期间不会触发写回。',
      suggestions: ['在下方输入框补充说明信息', '提交补充内容后点击“继续任务”恢复执行']
    };
  }
  if (code === 'verification' || lowered.includes('verification')) {
    return {
      title: '自动验证未通过',
      reason: raw ? `验证命令执行失败（${raw}）。` : '一项或多项验证命令未通过，已阻止自动完成。',
      impact: '原始项目文件未被改动，候选修改仅保留在任务隔离副本中。',
      suggestions: [
        '打开右侧“报告”页签查看失败命令与错误输出',
        '调整需求描述后重新发送任务或直接回滚副本'
      ]
    };
  }
  if (code === 'permission' || lowered.includes('permission')) {
    return {
      title: '工作区权限或边界冲突',
      reason: raw
        ? `操作因工作区安全权限策略被拦截（${raw}）。`
        : '操作超出受控工作区权限边界被安全拦截。',
      impact: '原始项目文件受边界保护未被修改，拦截事件已写入审计日志。',
      suggestions: [
        '确认目标路径位于已导入项目目录内且非符号链接',
        '检查本地目录读写权限后重新提交任务'
      ]
    };
  }
  return {
    title: '任务执行异常中止',
    reason: raw ? `服务内部执行异常（${raw}）。` : '任务执行过程中遇到未预期内部错误。',
    impact: '原始项目文件未被写回，可放心查看日志或回滚任务副本。',
    suggestions: ['复制下方请求 ID 以便对照服务端日志排查', '检查工具活动记录后重新发送任务']
  };
}

const statusIcon = (status: ToolCallStatus) => {
  if (status === 'completed') {
    return <Check size={13} />;
  }
  if (status === 'running') {
    return <CircleDashed size={13} className="spin-slow" />;
  }
  if (status === 'failed') {
    return <X size={13} />;
  }
  return <Circle size={13} />;
};

export function TaskProgress() {
  const { snapshot, controlTask, setActivePanel, loadReport } = useWorkspace();
  const [expandedTool, setExpandedTool] = useState<string | null>('tool-4');
  const [confirmCancel, setConfirmCancel] = useState(false);
  const [copiedId, setCopiedId] = useState(false);

  if (!snapshot) {
    return null;
  }

  const { task } = snapshot;
  const isPaused = task.status === 'PAUSED';
  const isCancelled = task.status === 'CANCELLED';
  const isFailed = task.status === 'FAILED';
  const isReviewReady = task.status === 'READY_FOR_REVIEW';
  const isWaitingUser = task.status === 'WAITING_USER';
  const isApplied = task.status === 'APPLIED';
  const canResume = isPaused || isWaitingUser;
  const controlsDisabled = isCancelled || isFailed || isReviewReady || isApplied;
  const statusLabel =
    task.status === 'PAUSED'
      ? '已暂停'
      : isWaitingUser
        ? '等待确认'
        : isApplied
          ? '已应用'
          : task.status === 'CANCELLED'
            ? '已取消'
            : task.status === 'FAILED'
              ? '执行失败'
              : task.status === 'READY_FOR_REVIEW'
                ? '等待审阅'
                : task.status === 'VERIFYING'
                  ? '正在验证'
                  : '正在执行';

  return (
    <section className="task-progress" aria-label="任务进度">
      <header className="task-progress__header">
        <div className="task-progress__status">
          <span className={`run-status run-status--${task.status.toLocaleLowerCase()}`}>
            {isPaused ? (
              <Pause size={13} />
            ) : isWaitingUser ? (
              <CircleAlert size={13} />
            ) : isCancelled || isFailed ? (
              <Ban size={13} />
            ) : isReviewReady || isApplied ? (
              <Check size={13} />
            ) : (
              <CircleDashed size={13} className="spin-slow" />
            )}
            {statusLabel}
          </span>
          <span className="task-progress__meta">
            <Clock3 size={13} />
            {task.elapsed}
          </span>
          <span className="task-progress__model">{task.model}</span>
        </div>
        <div className="task-progress__controls">
          <IconButton
            label="查看验证报告"
            size="small"
            onClick={() => {
              setActivePanel('report');
              void loadReport();
            }}
          >
            <FileCheck2 size={15} />
          </IconButton>
          <IconButton
            label={canResume ? '继续任务' : '暂停任务'}
            size="small"
            onClick={() => controlTask(canResume ? 'resume' : 'pause')}
            disabled={controlsDisabled}
          >
            {canResume ? <Play size={15} /> : <Pause size={15} />}
          </IconButton>
          <IconButton
            label="取消任务"
            size="small"
            onClick={() => setConfirmCancel(true)}
            disabled={controlsDisabled}
          >
            <X size={15} />
          </IconButton>
        </div>
      </header>

      <div className="task-progress__body">
        <div className="plan-steps">
          {task.steps.map((step) => (
            <div className={`plan-step plan-step--${step.status}`} key={step.id}>
              <span className="plan-step__marker">
                {step.status === 'completed' ? (
                  <Check size={12} />
                ) : step.status === 'active' ? (
                  <CircleDashed size={12} className="spin-slow" />
                ) : (
                  <Circle size={10} />
                )}
              </span>
              <span>{step.label}</span>
            </div>
          ))}
        </div>

        <div className="tool-log">
          <div className="tool-log__title">
            <TerminalSquare size={14} />
            工具活动
          </div>
          {task.toolCalls.map((tool) => (
            <button
              key={tool.id}
              className={`tool-call tool-call--${tool.status}`}
              onClick={() => setExpandedTool((current) => (current === tool.id ? null : tool.id))}
              aria-expanded={expandedTool === tool.id}
            >
              <span className="tool-call__status">{statusIcon(tool.status)}</span>
              <span className="tool-call__content">
                <span className="tool-call__summary">
                  <code>{tool.name}</code>
                  <span>{tool.summary}</span>
                  {tool.duration ? <small>{tool.duration}</small> : null}
                </span>
                {expandedTool === tool.id ? (
                  <span className="tool-call__detail">{tool.detail}</span>
                ) : null}
              </span>
            </button>
          ))}
          {isPaused || isWaitingUser || isFailed
            ? (() => {
                const issue = localizeIssue(task);
                const requestId = task.requestId || task.id;
                return (
                  <div
                    className={`task-callout ${isFailed ? 'task-callout--error' : ''}`}
                    role="status"
                  >
                    <div className="task-callout__lead">
                      {isPaused ? (
                        <RotateCcw size={14} />
                      ) : isWaitingUser ? (
                        <CircleAlert size={14} />
                      ) : (
                        <X size={14} />
                      )}
                      <strong>{issue.title}</strong>
                    </div>
                    <p className="task-callout__line">{issue.reason}</p>
                    <p className="task-callout__line">{issue.impact}</p>
                    <ul className="task-callout__suggestions">
                      {issue.suggestions.map((tip) => (
                        <li key={tip}>{tip}</li>
                      ))}
                    </ul>
                    <div className="task-callout__meta">
                      <span>
                        请求 ID：<code>{requestId}</code>
                      </span>
                      <button
                        type="button"
                        className="button button--secondary button--compact"
                        onClick={() => {
                          void navigator.clipboard?.writeText(requestId).catch(() => undefined);
                          setCopiedId(true);
                          window.setTimeout(() => setCopiedId(false), 1500);
                        }}
                      >
                        <Copy size={12} />
                        {copiedId ? '已复制请求 ID' : '复制请求 ID'}
                      </button>
                    </div>
                  </div>
                );
              })()
            : null}
        </div>
      </div>
      <Modal
        open={confirmCancel}
        title="取消当前任务"
        description="当前执行会停止，已有变更和审计记录仍会保留。"
        onClose={() => setConfirmCancel(false)}
        footer={
          <>
            <button className="button button--secondary" onClick={() => setConfirmCancel(false)}>
              继续执行
            </button>
            <button
              className="button button--danger"
              onClick={() => {
                void controlTask('cancel');
                setConfirmCancel(false);
              }}
            >
              取消任务
            </button>
          </>
        }
      >
        <p className="confirmation-copy">
          取消后可以继续查看和审阅当前 Diff，但任务不会再调用工具。
        </p>
      </Modal>
    </section>
  );
}
