import { ArrowUp, AtSign, CircleStop, Paperclip, ShieldCheck, WandSparkles } from 'lucide-react';
import { type ChangeEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { workspaceApi } from '../services/api';
import { useWorkspace } from '../state/WorkspaceContext';
import { IconButton } from './IconButton';
import { Modal } from './Modal';

export function Composer() {
  const { sendMessage, snapshot, controlTask, modelConsentConfirmed, confirmModelConsent } =
    useWorkspace();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [sending, setSending] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [referenceOpen, setReferenceOpen] = useState(false);
  const [pendingConsentMessage, setPendingConsentMessage] = useState<string | null>(null);
  const [disclosureOpen, setDisclosureOpen] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const attachmentRef = useRef<HTMLInputElement>(null);

  const activeSessionId = snapshot?.activeSessionId || '';
  const value = drafts[activeSessionId] || '';
  const filePaths = useMemo(() => {
    const collect = (nodes: NonNullable<typeof snapshot>['fileTree']): string[] =>
      nodes.flatMap((node) => (node.type === 'file' ? [node.path] : collect(node.children || [])));
    return snapshot ? collect(snapshot.fileTree) : [];
  }, [snapshot]);

  useEffect(() => {
    const textarea = textareaRef.current;
    if (!textarea) return;
    textarea.style.height = '0px';
    textarea.style.height = `${Math.min(textarea.scrollHeight, 144)}px`;
  }, [activeSessionId, value]);

  if (!snapshot) return null;

  const performSubmit = async (message: string, consentConfirmed: boolean) => {
    setSubmitError(null);
    setDrafts((current) => ({ ...current, [activeSessionId]: '' }));
    setSending(true);
    try {
      await sendMessage(message, { modelConsentConfirmed: consentConfirmed });
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : 'Message could not be sent.');
      setDrafts((current) => ({ ...current, [activeSessionId]: message }));
    } finally {
      setSending(false);
      textareaRef.current?.focus();
    }
  };

  const submit = async () => {
    if (!value.trim() || sending || !activeSessionId) return;
    if (workspaceApi.isLiveBackend && !modelConsentConfirmed) {
      setPendingConsentMessage(value);
      setDisclosureOpen(true);
      return;
    }
    await performSubmit(value, modelConsentConfirmed);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void submit();
    }
  };

  const attachFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 32 * 1024) {
      setSubmitError('Attachments are limited to 32 KB of text.');
      return;
    }
    try {
      const content = await file.text();
      setDrafts((current) => ({
        ...current,
        [activeSessionId]: `${current[activeSessionId] || ''}${current[activeSessionId] ? '\n\n' : ''}[Attached: ${file.name}]\n${content}`
      }));
    } catch {
      setSubmitError('The selected file could not be read as text.');
    }
  };

  const isRunning = ['CREATED', 'PRECHECKING', 'PLANNING', 'EXECUTING', 'VERIFYING'].includes(
    snapshot.task.status
  );

  return (
    <div className="composer-wrap">
      <div className="composer">
        <textarea
          key={snapshot.activeSessionId}
          ref={textareaRef}
          value={value}
          onChange={(event) =>
            setDrafts((current) => ({ ...current, [activeSessionId]: event.target.value }))
          }
          onKeyDown={onKeyDown}
          placeholder="Describe a task or continue the conversation"
          rows={1}
          aria-label="任务消息"
        />
        <input
          ref={attachmentRef}
          className="composer__file-input"
          type="file"
          accept="text/*,.md,.json,.ts,.tsx,.js,.jsx,.py,.java,.go,.css,.html,.yml,.yaml"
          onChange={attachFile}
        />
        <div className="composer__toolbar">
          <div className="composer__tools">
            <IconButton
              label="Add text attachment"
              size="small"
              onClick={() => attachmentRef.current?.click()}
            >
              <Paperclip size={16} />
            </IconButton>
            <IconButton
              label="Reference project file"
              size="small"
              onClick={() => setReferenceOpen((open) => !open)}
            >
              <AtSign size={16} />
            </IconButton>
            {referenceOpen ? (
              <select
                className="composer__reference-select"
                aria-label="Reference project file"
                defaultValue=""
                onChange={(event) => {
                  const filePath = event.target.value;
                  if (!filePath) return;
                  setDrafts((current) => ({
                    ...current,
                    [activeSessionId]: `${current[activeSessionId] || ''}${current[activeSessionId] ? ' ' : ''}@${filePath}`
                  }));
                  setReferenceOpen(false);
                }}
              >
                <option value="">Select file</option>
                {filePaths.map((filePath) => (
                  <option key={filePath} value={filePath}>
                    {filePath}
                  </option>
                ))}
              </select>
            ) : null}
            <span className="composer__mode">
              <WandSparkles size={14} />
              Agent
            </span>
            <button
              type="button"
              className="composer__disclosure-trigger"
              onClick={() => setDisclosureOpen(true)}
            >
              <ShieldCheck size={13} />
              发送范围
            </button>
          </div>
          <div className="composer__submit-area">
            {isRunning ? (
              <IconButton
                label="停止当前任务"
                size="small"
                className="composer__stop"
                onClick={() => void controlTask('cancel')}
              >
                <CircleStop size={17} />
              </IconButton>
            ) : null}
            <button
              className="composer__send"
              aria-label="发送"
              title="发送"
              onClick={() => void submit()}
              disabled={!value.trim() || sending || !activeSessionId}
            >
              <ArrowUp size={17} />
            </button>
          </div>
        </div>
      </div>
      {submitError ? (
        <div className="composer__error" role="alert">
          {submitError}
        </div>
      ) : null}
      <Modal
        open={disclosureOpen}
        title="外部模型数据流向告知与发送范围确认"
        description="首次提交任务前，请确认将向外部模型发送的内容类别与文件范围。"
        onClose={() => {
          setDisclosureOpen(false);
          setPendingConsentMessage(null);
        }}
        footer={
          <>
            <button
              className="button button--secondary"
              onClick={() => {
                setDisclosureOpen(false);
                setPendingConsentMessage(null);
              }}
            >
              暂不发送
            </button>
            <button
              className="button button--primary"
              onClick={() => {
                const queued = pendingConsentMessage;
                confirmModelConsent();
                setDisclosureOpen(false);
                setPendingConsentMessage(null);
                if (queued) {
                  void performSubmit(queued, true);
                }
              }}
            >
              同意发送
            </button>
          </>
        }
      >
        <div className="disclosure-body">
          <p className="confirmation-copy">
            外发内容类别：仅发送任务目标、最小化相关代码片段与结构化索引摘要；已自动排除
            <code>.env</code>、<code>.key</code>、<code>.pem</code> 等敏感凭据文件。
          </p>
          <p className="confirmation-copy">
            发送文件清单与规模：当前项目共 {filePaths.length} 个受管文本文件
            {filePaths.length > 0
              ? `（示例：${filePaths.slice(0, 6).join('、')}${filePaths.length > 6 ? ' 等' : ''}）`
              : ''}
            。确认前不会向外部模型发送任何请求；原始项目目录在显式应用前始终隔离保护。
          </p>
        </div>
      </Modal>
    </div>
  );
}
