import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  RefreshCw,
  SkipForward,
  XCircle
} from 'lucide-react';
import { useWorkspace } from '../state/WorkspaceContext';
import type { BackendVerificationResult } from '../types';

function verificationStatusMeta(status: BackendVerificationResult['status']) {
  if (status === 'PASSED') {
    return { label: '已通过', tone: 'passed', Icon: CheckCircle2 };
  }
  if (status === 'SKIPPED') {
    return { label: '未执行 / 已跳过', tone: 'skipped', Icon: SkipForward };
  }
  if (status === 'ERROR') {
    return { label: '执行错误', tone: 'error', Icon: AlertTriangle };
  }
  return { label: '验证失败', tone: 'failed', Icon: XCircle };
}

export function ReportViewer() {
  const { snapshot, taskReport, reportLoading, reportError, loadReport } = useWorkspace();

  if (!snapshot) {
    return null;
  }

  const sseVerifications = snapshot.task.verifications || [];
  const reportVerifications = Array.isArray(taskReport?.verifications)
    ? taskReport.verifications
    : [];
  const verifications: BackendVerificationResult[] =
    reportVerifications.length > 0
      ? reportVerifications.map((item, index) => {
          const fallback =
            sseVerifications[index] ||
            sseVerifications.find((candidate) => candidate.status === item.status);
          return {
            ...item,
            command: item.command || fallback?.command || '',
            outputSummary: item.outputSummary || fallback?.outputSummary
          };
        })
      : sseVerifications;
  const changes =
    Array.isArray(taskReport?.changes) && taskReport.changes.length > 0
      ? taskReport.changes
      : snapshot.changes;
  const risks = Array.isArray(taskReport?.risks) ? taskReport.risks : [];

  return (
    <div className="report-viewer">
      <header className="report-header">
        <div>
          <strong>验证与任务报告</strong>
          <span className="report-header__meta">
            {taskReport?.summary ||
              `${changes.length} 项文件变更，${verifications.length} 条验证记录`}
          </span>
        </div>
        <button
          className="button button--secondary button--compact"
          onClick={() => void loadReport()}
          disabled={reportLoading || !snapshot.task.id}
        >
          <RefreshCw size={14} />
          {reportLoading ? '刷新报告中' : '刷新报告'}
        </button>
      </header>

      {reportError ? (
        <div className="report-callout report-callout--error" role="alert">
          报告请求异常：{reportError}
        </div>
      ) : null}

      <section className="report-section">
        <h3>验证结果明细</h3>
        {verifications.length === 0 ? (
          <p className="report-empty" role="note">
            当前任务尚未记录已执行的验证命令，请勿据此认定变更已通过自动测试。
          </p>
        ) : (
          <div className="report-list">
            {verifications.map((item, index) => {
              const { label, tone, Icon } = verificationStatusMeta(item.status);
              return (
                <article
                  className={`report-card report-card--${tone}`}
                  key={item.id || `${item.status}-${index}`}
                >
                  <div className="report-card__head">
                    <span className={`report-badge report-badge--${tone}`}>
                      <Icon size={13} />
                      {label}（{item.status}）
                    </span>
                    <code>{item.command || '未记录具体命令'}</code>
                  </div>
                  {item.outputSummary ? (
                    <p className="report-card__detail">{item.outputSummary}</p>
                  ) : item.status === 'ERROR' ? (
                    <p className="report-card__detail">
                      命令执行过程发生异常（请检查命令权限、运行环境或退出码）。
                    </p>
                  ) : item.status === 'SKIPPED' ? (
                    <p className="report-card__detail">该验证项未实际执行，需人工核查或补跑。</p>
                  ) : null}
                </article>
              );
            })}
          </div>
        )}
      </section>

      <section className="report-section">
        <h3>变更文件范围（{changes.length}）</h3>
        {changes.length === 0 ? (
          <p className="report-empty">本任务未产生源码文件改动。</p>
        ) : (
          <ul className="report-files">
            {changes.map((change) => (
              <li key={change.id}>
                <FileText size={14} />
                <code>{change.path}</code>
                <span>
                  +{change.additions} / -{change.deletions}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {risks.length > 0 ? (
        <section className="report-section">
          <h3>风险与未验证事项</h3>
          <ul className="report-risks">
            {risks.map((risk, index) => (
              <li key={`${risk}-${index}`}>{risk}</li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}
