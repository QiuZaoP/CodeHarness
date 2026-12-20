import {
  createContext,
  type PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState
} from 'react';
import { workspaceApi } from '../services/api';
import { workspaceEvents } from '../services/events';
import type {
  BackendTask,
  BackendTaskReport,
  BackendVerificationResult,
  FileChange,
  Message,
  SearchResult,
  ToolCall,
  WorkspaceEvent,
  WorkspaceSnapshot
} from '../types';

const MODEL_CONSENT_STORAGE_KEY = 'codeharness.model_consent.confirmed';
const INDEX_FALLBACK_STORAGE_KEY = 'codeharness.index_fallback.notice';

function readStoredFallbackNotice(): { projectId: string; message: string } | null {
  try {
    const raw = window.sessionStorage.getItem(INDEX_FALLBACK_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { projectId?: unknown; message?: unknown };
    if (typeof parsed.projectId === 'string' && typeof parsed.message === 'string') {
      return { projectId: parsed.projectId, message: parsed.message };
    }
  } catch {
    // Ignore storage errors in restricted contexts.
  }
  return null;
}

function writeStoredFallbackNotice(entry: { projectId: string; message: string } | null) {
  try {
    if (!entry) {
      window.sessionStorage.removeItem(INDEX_FALLBACK_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(INDEX_FALLBACK_STORAGE_KEY, JSON.stringify(entry));
    }
  } catch {
    // Ignore storage errors in restricted contexts.
  }
}

type WorkspaceContextValue = {
  snapshot: WorkspaceSnapshot | null;
  loading: boolean;
  error: string | null;
  activePanel: 'code' | 'changes' | 'report';
  activeFileLine: number | null;
  searchOpen: boolean;
  searchQuery: string;
  searchResults: SearchResult[];
  indexFallbackNotice: string | null;
  modelConsentConfirmed: boolean;
  taskReport: BackendTaskReport | null;
  reportLoading: boolean;
  reportError: string | null;
  importProject: (path: string) => Promise<void>;
  dismissIndexFallbackNotice: () => void;
  confirmModelConsent: () => void;
  selectProject: (projectId: string) => Promise<void>;
  selectSession: (sessionId: string) => Promise<void>;
  createSession: () => void;
  sendMessage: (content: string, options?: { modelConsentConfirmed?: boolean }) => Promise<void>;
  openFile: (path: string, line?: number) => Promise<void>;
  closeFile: (path: string) => void;
  setActivePanel: (panel: 'code' | 'changes' | 'report') => void;
  loadReport: () => Promise<void>;
  setSearchOpen: (open: boolean) => void;
  setSearchQuery: (query: string) => void;
  runSearch: (query: string) => Promise<void>;
  controlTask: (action: 'pause' | 'resume' | 'cancel') => Promise<void>;
  decideChange: (changeId: string, decision: FileChange['decision']) => Promise<void>;
  applyTask: () => Promise<void>;
  rollbackTask: () => Promise<void>;
};

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

const currentTime = () =>
  new Date().toLocaleTimeString('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  });

function sessionStatusForTask(
  status: WorkspaceSnapshot['task']['status']
): WorkspaceSnapshot['sessions'][number]['status'] {
  if (status === 'CANCELLED') {
    return 'cancelled';
  }
  if (status === 'FAILED') {
    return 'failed';
  }
  if (status === 'APPLIED') {
    return 'completed';
  }
  if (status === 'PAUSED' || status === 'READY_FOR_REVIEW' || status === 'WAITING_USER') {
    return 'waiting';
  }
  if (status === 'CREATED') {
    return 'idle';
  }
  return 'running';
}

function taskFromBackend(task: BackendTask): WorkspaceSnapshot['task'] {
  return workspaceApi.mapBackendTask(task);
}

function statusFromEvent(event: WorkspaceEvent): WorkspaceSnapshot['task']['status'] | null {
  if (event.type === 'task.state_changed') {
    return (event.payload.to as WorkspaceSnapshot['task']['status']) || null;
  }
  if (event.type === 'task.completed') {
    return 'READY_FOR_REVIEW';
  }
  if (event.type === 'task.failed') {
    return 'FAILED';
  }
  if (event.type === 'task.paused') {
    return 'PAUSED';
  }
  if (event.type === 'task.waiting_user') {
    return 'WAITING_USER';
  }
  if (event.type === 'task.resumed') {
    return (event.payload.status as WorkspaceSnapshot['task']['status']) || 'EXECUTING';
  }
  if (event.type === 'task.cancelled') {
    return 'CANCELLED';
  }
  if (event.type === 'task.applied') {
    return 'APPLIED';
  }
  return null;
}

function reconcileSubmittedMessage(
  messages: Message[],
  optimisticMessageId: string,
  persistedMessage: Message
): Message[] {
  if (messages.some((message) => message.id === persistedMessage.id)) {
    return messages.filter((message) => message.id !== optimisticMessageId);
  }

  if (persistedMessage.role === 'assistant') {
    return [...messages, persistedMessage];
  }

  const optimisticIndex = messages.findIndex((message) => message.id === optimisticMessageId);
  if (optimisticIndex === -1) {
    return [...messages, persistedMessage];
  }

  const nextMessages = [...messages];
  nextMessages[optimisticIndex] = persistedMessage;
  return nextMessages;
}

function mergeSessionMessages(currentMessages: Message[], persistedMessages: Message[]): Message[] {
  const merged = [...persistedMessages];
  for (const message of currentMessages) {
    if (!merged.some((candidate) => candidate.id === message.id)) {
      merged.push(message);
    }
  }
  return merged;
}

export function WorkspaceProvider({ children }: PropsWithChildren) {
  const [snapshot, setSnapshot] = useState<WorkspaceSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activePanel, setActivePanel] = useState<'code' | 'changes' | 'report'>('code');
  const [activeFileLine, setActiveFileLine] = useState<number | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [indexFallbackNotice, setIndexFallbackNotice] = useState<string | null>(null);
  const [modelConsentConfirmed, setModelConsentConfirmed] = useState<boolean>(() => {
    try {
      return window.sessionStorage.getItem(MODEL_CONSENT_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  const [taskReport, setTaskReport] = useState<BackendTaskReport | null>(null);
  const [reportLoading, setReportLoading] = useState(false);
  const [reportError, setReportError] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    workspaceApi
      .getSnapshot()
      .then((nextSnapshot) => {
        if (alive) {
          setSnapshot(nextSnapshot);
          const stored = readStoredFallbackNotice();
          if (stored && stored.projectId === nextSnapshot.activeProjectId) {
            setIndexFallbackNotice(stored.message);
          }
        }
      })
      .catch((caught: unknown) => {
        if (alive) {
          setError(caught instanceof Error ? caught.message : '工作区加载失败');
        }
      })
      .finally(() => {
        if (alive) {
          setLoading(false);
        }
      });

    return () => {
      alive = false;
    };
  }, []);

  const taskId = snapshot?.task.id;
  const activeSessionId = snapshot?.activeSessionId;

  useEffect(() => {
    if (!taskId) {
      return;
    }

    return workspaceEvents.subscribe(taskId, (event) => {
      if ((event.type === 'task.completed' || event.type === 'task.cancelled') && activeSessionId) {
        void workspaceApi
          .getSessionState(activeSessionId)
          .then((state) => {
            setSnapshot((current) =>
              current?.task.id === event.taskId && current.activeSessionId === activeSessionId
                ? {
                    ...current,
                    task: state.task ?? current.task,
                    messages: {
                      ...current.messages,
                      [activeSessionId]: state.messages
                    },
                    changes: state.changes
                  }
                : current
            );
          })
          .catch((caught: unknown) => {
            setError(caught instanceof Error ? caught.message : '会话加载失败');
          });
      } else if (event.type === 'change.updated') {
        void workspaceApi
          .getChanges(event.taskId)
          .then((changes) => {
            setSnapshot((current) =>
              current?.task.id === event.taskId ? { ...current, changes } : current
            );
          })
          .catch((caught: unknown) => {
            setError(caught instanceof Error ? caught.message : '变更加载失败');
          });
      }
      setSnapshot((current) => {
        if (!current) {
          return current;
        }

        const nextStatus = statusFromEvent(event);
        if (nextStatus) {
          const completionMessageId =
            event.type === 'task.completed' && typeof event.payload.messageId === 'string'
              ? event.payload.messageId
              : undefined;
          const terminalMessage =
            event.type === 'task.completed'
              ? typeof event.payload.summary === 'string' && event.payload.summary.trim()
                ? event.payload.summary
                : 'Task completed. Review the generated changes before applying them.'
              : event.type === 'task.failed'
                ? `Task failed: ${String(event.payload.message || 'Unknown error')}`
                : event.type === 'task.cancelled'
                  ? 'Task was cancelled. No further tools will run.'
                  : event.type === 'task.paused'
                    ? 'Task is paused. You can resume it when ready.'
                    : event.type === 'task.waiting_user'
                      ? String(event.payload.message || 'Task is waiting for user input.')
                      : undefined;
          const terminalMessageId = completionMessageId ?? `event-${event.id}`;
          const activeMessages = current.activeSessionId
            ? current.messages[current.activeSessionId] || []
            : [];
          const shouldAppendMessage =
            terminalMessage !== undefined &&
            current.activeSessionId !== '' &&
            !activeMessages.some((message) => message.id === terminalMessageId);
          return {
            ...current,
            task: {
              ...current.task,
              status: nextStatus,
              requestId:
                typeof event.payload.requestId === 'string'
                  ? event.payload.requestId
                  : current.task.requestId,
              failureCode:
                typeof event.payload.code === 'string'
                  ? event.payload.code
                  : ['task.resumed', 'task.completed', 'task.applied'].includes(event.type)
                    ? undefined
                    : current.task.failureCode,
              stopReason:
                event.type === 'task.waiting_user' ||
                event.type === 'task.failed' ||
                event.type === 'task.paused'
                  ? typeof event.payload.message === 'string' && event.payload.message.trim()
                    ? event.payload.message
                    : current.task.stopReason ||
                      (event.type === 'task.waiting_user'
                        ? 'Task is waiting for user input.'
                        : undefined)
                  : ['task.resumed', 'task.completed', 'task.applied'].includes(event.type)
                    ? undefined
                    : current.task.stopReason
            },
            sessions: current.sessions.map((session) =>
              session.id === current.activeSessionId
                ? {
                    ...session,
                    status: sessionStatusForTask(nextStatus)
                  }
                : session
            ),
            messages: shouldAppendMessage
              ? {
                  ...current.messages,
                  [current.activeSessionId]: [
                    ...activeMessages,
                    {
                      id: terminalMessageId,
                      role: 'assistant',
                      content: terminalMessage,
                      createdAt: currentTime()
                    }
                  ]
                }
              : current.messages
          };
        }

        if (event.type === 'task.plan.updated') {
          const plan = event.payload.plan as BackendTask['plan'];
          return {
            ...current,
            task: {
              ...current.task,
              steps:
                plan?.steps.map((step) => ({
                  id: step.id,
                  label: step.title,
                  status:
                    step.status === 'DONE'
                      ? 'completed'
                      : step.status === 'RUNNING'
                        ? 'active'
                        : 'pending'
                })) || []
            }
          };
        }

        if (event.type === 'verification.completed') {
          const verification = event.payload.verification as BackendVerificationResult | undefined;
          if (!verification || !verification.status) {
            return current;
          }
          const existing = current.task.verifications || [];
          return {
            ...current,
            task: {
              ...current.task,
              verifications: [...existing, verification]
            }
          };
        }

        if (event.type === 'tool.started' || event.type === 'tool.completed') {
          const toolName = String(event.payload.toolName || 'tool');
          const toolId = `event-tool-${event.id}`;
          const tool: ToolCall = {
            id: toolId,
            name: toolName,
            summary: event.type === 'tool.started' ? '开始执行工具' : '工具执行完成',
            detail: JSON.stringify(event.payload),
            status:
              event.type === 'tool.started'
                ? 'running'
                : event.payload.error
                  ? 'failed'
                  : 'completed'
          };
          return {
            ...current,
            task: {
              ...current.task,
              toolCalls: [...current.task.toolCalls, tool]
            }
          };
        }
        return current;
      });
    });
  }, [activeSessionId, taskId]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen(true);
      }
      if (event.key === 'Escape') {
        setSearchOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const loadReport = useCallback(async () => {
    const activeTaskId = snapshot?.task.id;
    if (!activeTaskId) {
      setTaskReport(null);
      return;
    }
    setReportLoading(true);
    setReportError(null);
    try {
      const report = await workspaceApi.getReport(activeTaskId);
      setTaskReport(report);
    } catch (caught: unknown) {
      setReportError(caught instanceof Error ? caught.message : '验证报告加载失败');
    } finally {
      setReportLoading(false);
    }
  }, [snapshot?.task.id]);

  useEffect(() => {
    if (activePanel === 'report' && taskId) {
      void loadReport();
    }
  }, [activePanel, loadReport, taskId]);

  const dismissIndexFallbackNotice = useCallback(() => {
    setIndexFallbackNotice(null);
    writeStoredFallbackNotice(null);
  }, []);

  const confirmModelConsent = useCallback(() => {
    setModelConsentConfirmed(true);
    try {
      window.sessionStorage.setItem(MODEL_CONSENT_STORAGE_KEY, 'true');
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }, []);

  const importProject = useCallback(async (path: string) => {
    const project = await workspaceApi.importProject(path);
    if (project.indexDegraded) {
      const notice =
        '结构化索引构建耗时较长，已自动降级为文本检索模式。项目文件已成功导入，可直接浏览与全文搜索，后台索引完成后将自动生效。';
      setIndexFallbackNotice(notice);
      writeStoredFallbackNotice({ projectId: project.id, message: notice });
    } else {
      setIndexFallbackNotice(null);
      writeStoredFallbackNotice(null);
    }
    setLoading(true);
    try {
      setSnapshot(await workspaceApi.getSnapshot(project.id));
    } finally {
      setLoading(false);
    }
  }, []);

  const selectProject = useCallback(async (projectId: string) => {
    setLoading(true);
    setError(null);
    try {
      setSnapshot(await workspaceApi.getSnapshot(projectId));
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : '项目加载失败');
    } finally {
      setLoading(false);
    }
  }, []);

  const selectSession = useCallback(async (sessionId: string) => {
    setError(null);
    try {
      const state = await workspaceApi.getSessionState(sessionId);
      setSnapshot((current) =>
        current
          ? {
              ...current,
              activeSessionId: sessionId,
              sessions: current.sessions.map((session) =>
                session.id === sessionId ? { ...session, unread: false } : session
              ),
              messages: {
                ...current.messages,
                [sessionId]: state.messages
              },
              task: state.task || {
                ...current.task,
                id: '',
                status: 'CREATED',
                steps: [],
                toolCalls: []
              },
              changes: state.changes
            }
          : current
      );
    } catch (caught: unknown) {
      setError(caught instanceof Error ? caught.message : '会话加载失败');
    }
  }, []);

  const createSession = useCallback(async () => {
    const projectId = snapshot?.activeProjectId;
    if (!projectId) {
      return;
    }
    const backendSession = await workspaceApi.createSession(projectId);
    const id = backendSession.id;
    setSnapshot((current) =>
      current
        ? {
            ...current,
            activeSessionId: id,
            task: {
              ...current.task,
              id: '',
              status: 'CREATED',
              steps: [],
              toolCalls: []
            },
            sessions: [
              {
                id,
                title: '新任务',
                preview: '描述你希望在代码库中完成的工作。',
                updatedAt: '刚刚',
                status: 'idle'
              },
              ...current.sessions
            ],
            messages: {
              ...current.messages,
              [id]: []
            }
          }
        : current
    );
  }, [snapshot?.activeProjectId]);

  const sendMessage = useCallback(
    async (content: string, options?: { modelConsentConfirmed?: boolean }) => {
      const trimmed = content.trim();
      const activeSessionId = snapshot?.activeSessionId;
      if (!trimmed || !activeSessionId) {
        return;
      }

      const userMessage: Message = {
        id: `optimistic-user-${Date.now()}`,
        role: 'user',
        content: trimmed,
        createdAt: currentTime()
      };

      setSnapshot((current) => {
        if (!current) {
          return current;
        }
        return {
          ...current,
          sessions: current.sessions.map((session) =>
            session.id === activeSessionId
              ? {
                  ...session,
                  title: session.title === '新任务' ? trimmed.slice(0, 24) : session.title,
                  preview: trimmed,
                  updatedAt: '刚刚',
                  status: 'running'
                }
              : session
          ),
          messages: {
            ...current.messages,
            [activeSessionId]: [...(current.messages[activeSessionId] || []), userMessage]
          }
        };
      });

      const activeProjectId = snapshot?.activeProjectId;
      if (!activeProjectId) {
        return;
      }
      const consent = options?.modelConsentConfirmed ?? modelConsentConfirmed;
      const result = await workspaceApi.sendMessage(
        activeSessionId,
        activeProjectId,
        trimmed,
        consent ? { modelConsentConfirmed: true } : undefined
      );
      setSnapshot((current) =>
        current
          ? {
              ...current,
              task: result.task ? taskFromBackend(result.task) : current.task,
              messages: {
                ...current.messages,
                [activeSessionId]: reconcileSubmittedMessage(
                  current.messages[activeSessionId] || [],
                  userMessage.id,
                  result.message
                )
              }
            }
          : current
      );
      const state = await workspaceApi.getSessionState(activeSessionId);
      setSnapshot((current) =>
        current
          ? {
              ...current,
              task: state.task || current.task,
              messages: {
                ...current.messages,
                [activeSessionId]: mergeSessionMessages(
                  current.messages[activeSessionId] || [],
                  state.messages
                )
              },
              changes: state.changes
            }
          : current
      );
    },
    [modelConsentConfirmed, snapshot?.activeProjectId, snapshot?.activeSessionId]
  );

  const openFile = useCallback(
    async (path: string, line?: number) => {
      const projectId = snapshot?.activeProjectId;
      if (!projectId) return;
      try {
        const file = await workspaceApi.getProjectFile(projectId, path);
        setSnapshot((current) =>
          current
            ? {
                ...current,
                activeFilePath: path,
                files: { ...current.files, [path]: file },
                openFilePaths: current.openFilePaths.includes(path)
                  ? current.openFilePaths
                  : [...current.openFilePaths, path]
              }
            : current
        );
        setActiveFileLine(line ?? null);
        setActivePanel('code');
        setSearchOpen(false);
      } catch (caught: unknown) {
        setError(caught instanceof Error ? caught.message : 'Unable to open file');
      }
    },
    [snapshot?.activeProjectId]
  );

  const closeFile = useCallback((path: string) => {
    setSnapshot((current) => {
      if (!current || current.openFilePaths.length === 1) {
        return current;
      }
      const openFilePaths = current.openFilePaths.filter((openPath) => openPath !== path);
      return {
        ...current,
        openFilePaths,
        activeFilePath:
          current.activeFilePath === path
            ? openFilePaths[openFilePaths.length - 1]
            : current.activeFilePath
      };
    });
  }, []);

  const runSearch = useCallback(
    async (query: string) => {
      setSearchQuery(query);
      if (!snapshot) {
        return;
      }
      const results = await workspaceApi.searchFiles(snapshot, query);
      setSearchResults(results);
    },
    [snapshot]
  );

  const controlTask = useCallback(
    async (action: 'pause' | 'resume' | 'cancel') => {
      if (!snapshot) {
        return;
      }
      if (!snapshot.task.id) {
        return;
      }
      if (action === 'cancel') {
        setSnapshot((current) =>
          current
            ? {
                ...current,
                task: { ...current.task, status: 'CANCELLED' },
                sessions: current.sessions.map((session) =>
                  session.id === current.activeSessionId
                    ? { ...session, status: 'cancelled' }
                    : session
                )
              }
            : current
        );
      }
      let result: { status: WorkspaceSnapshot['task']['status'] };
      try {
        result = await workspaceApi.controlTask(snapshot.task.id, action);
      } catch (caught: unknown) {
        setError(caught instanceof Error ? caught.message : 'Task control request failed');
        throw caught;
      }
      setSnapshot((current) =>
        current
          ? {
              ...current,
              task: { ...current.task, status: result.status },
              sessions: current.sessions.map((session) =>
                session.id === current.activeSessionId
                  ? {
                      ...session,
                      status: sessionStatusForTask(result.status)
                    }
                  : session
              )
            }
          : current
      );
    },
    [snapshot]
  );

  const decideChange = useCallback(
    async (changeId: string, decision: FileChange['decision']) => {
      if (decision === 'pending') {
        return;
      }
      const change = snapshot?.changes.find((item) => item.id === changeId);
      const taskId = snapshot?.task.id;
      if (!change || !taskId) {
        return;
      }
      const updated = await workspaceApi.decideChange(taskId, changeId, decision, change.version);
      setSnapshot((current) =>
        current
          ? {
              ...current,
              changes: current.changes.map((item) => (item.id === changeId ? updated : item))
            }
          : current
      );
    },
    [snapshot?.changes, snapshot?.task.id]
  );

  const rollbackTask = useCallback(async () => {
    if (!snapshot) {
      return;
    }

    const task = await workspaceApi.rollbackTask(snapshot.task.id);
    setSnapshot((current) =>
      current
        ? {
            ...current,
            task: task ? taskFromBackend(task) : { ...current.task, status: 'CANCELLED' },
            sessions: current.sessions.map((session) =>
              session.id === current.activeSessionId ? { ...session, status: 'cancelled' } : session
            ),
            changes: []
          }
        : current
    );
  }, [snapshot]);

  const applyTask = useCallback(async () => {
    if (!snapshot?.task.id) {
      return;
    }
    const task = await workspaceApi.applyTask(snapshot.task.id);
    setSnapshot((current) =>
      current
        ? {
            ...current,
            task: task ? taskFromBackend(task) : { ...current.task, status: 'APPLIED' },
            sessions: current.sessions.map((session) =>
              session.id === current.activeSessionId ? { ...session, status: 'completed' } : session
            )
          }
        : current
    );
  }, [snapshot?.task.id]);

  const value = useMemo(
    () => ({
      snapshot,
      loading,
      error,
      activePanel,
      activeFileLine,
      searchOpen,
      searchQuery,
      searchResults,
      indexFallbackNotice,
      modelConsentConfirmed,
      taskReport,
      reportLoading,
      reportError,
      importProject,
      dismissIndexFallbackNotice,
      confirmModelConsent,
      selectProject,
      selectSession,
      createSession,
      sendMessage,
      openFile,
      closeFile,
      setActivePanel,
      loadReport,
      setSearchOpen,
      setSearchQuery,
      runSearch,
      controlTask,
      decideChange,
      applyTask,
      rollbackTask
    }),
    [
      snapshot,
      loading,
      error,
      activePanel,
      activeFileLine,
      searchOpen,
      searchQuery,
      searchResults,
      indexFallbackNotice,
      modelConsentConfirmed,
      taskReport,
      reportLoading,
      reportError,
      importProject,
      dismissIndexFallbackNotice,
      confirmModelConsent,
      selectProject,
      selectSession,
      createSession,
      sendMessage,
      openFile,
      closeFile,
      loadReport,
      runSearch,
      controlTask,
      decideChange,
      applyTask,
      rollbackTask
    ]
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace() {
  const value = useContext(WorkspaceContext);
  if (!value) {
    throw new Error('useWorkspace must be used inside WorkspaceProvider');
  }
  return value;
}
