import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from './App';
import { initialSnapshot } from './data/mockData';
import { workspaceApi } from './services/api';
import { workspaceEvents } from './services/events';
import type { BackendTaskReport, WorkspaceEvent } from './types';

afterEach(() => {
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

describe('D08-D13 frontend defect regressions', () => {
  it('D09: shows isolation notices and per-file intent summaries in diff review', async () => {
    const user = userEvent.setup();
    render(<App />);

    await screen.findByRole('heading', { name: '修复登录接口偶发 500' });
    await user.click(screen.getByRole('tab', { name: /变更/ }));

    expect(screen.getByText(/原始项目原件未被改动/)).toBeInTheDocument();
    const intentNotes = document.querySelectorAll('.diff-file__intent[role="note"]');
    expect(intentNotes).toHaveLength(2);
    expect(intentNotes[0]?.textContent).toMatch(/改动意图/);

    await user.click(screen.getByRole('button', { name: '全部接受' }));
    const dialog = screen.getByRole('dialog', { name: '接受全部变更' });
    expect(dialog.textContent).toMatch(/隔离|原始项目|原件|副本/);
  });

  it('D10: renders localized Chinese recovery guidance and copyable request ID for task failures', async () => {
    const snapshot = structuredClone(initialSnapshot);
    let emit: ((event: WorkspaceEvent) => void) | undefined;
    vi.spyOn(workspaceApi, 'getSnapshot').mockResolvedValue(snapshot);
    vi.spyOn(workspaceEvents, 'subscribe').mockImplementation((_taskId, onEvent) => {
      emit = onEvent;
      return () => undefined;
    });

    render(<App />);
    await waitFor(() => expect(emit).toBeDefined());

    act(() =>
      emit?.({
        schemaVersion: '1.0.0',
        id: 101,
        taskId: snapshot.task.id,
        type: 'task.failed',
        timestamp: '2026-12-20T06:00:00.000Z',
        payload: {
          code: 'verification',
          message: 'One or more verification commands failed',
          requestId: 'req-d10-test-01'
        }
      })
    );

    expect(await screen.findByText('自动验证未通过')).toBeInTheDocument();
    expect(screen.getByText(/原始项目文件未被改动/)).toBeInTheDocument();
    expect(screen.getByText('req-d10-test-01')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '复制请求 ID' })).toBeInTheDocument();
  });

  it('D11: opens model data-flow disclosure modal before sending in live backend mode', async () => {
    const user = userEvent.setup();
    const snapshot = structuredClone(initialSnapshot);
    vi.spyOn(workspaceApi, 'getSnapshot').mockResolvedValue(snapshot);
    vi.spyOn(workspaceEvents, 'subscribe').mockImplementation(() => () => undefined);
    const sendSpy = vi.spyOn(workspaceApi, 'sendMessage').mockResolvedValue({
      message: {
        id: 'm-1',
        role: 'user',
        content: '检查路由权限',
        createdAt: '12:00'
      }
    });
    const originalLive = workspaceApi.isLiveBackend;
    Object.defineProperty(workspaceApi, 'isLiveBackend', {
      configurable: true,
      value: true
    });

    try {
      render(<App />);
      await screen.findByRole('heading', { name: '修复登录接口偶发 500' });

      const input = screen.getByRole('textbox', { name: '任务消息' });
      fireEvent.change(input, { target: { value: '检查路由权限' } });
      await user.click(screen.getByRole('button', { name: '发送' }));

      const modal = await screen.findByRole('dialog', {
        name: '外部模型数据流向告知与发送范围确认'
      });
      expect(modal.textContent).toMatch(/\.env/);
      expect(sendSpy).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: '暂不发送' }));
      expect(sendSpy).not.toHaveBeenCalled();

      await user.click(screen.getByRole('button', { name: '发送' }));
      await screen.findByRole('dialog', { name: '外部模型数据流向告知与发送范围确认' });
      await user.click(screen.getByRole('button', { name: '同意发送' }));

      await waitFor(() =>
        expect(sendSpy).toHaveBeenCalledWith(
          snapshot.activeSessionId,
          snapshot.activeProjectId,
          '检查路由权限',
          { modelConsentConfirmed: true }
        )
      );
    } finally {
      Object.defineProperty(workspaceApi, 'isLiveBackend', {
        configurable: true,
        value: originalLive
      });
    }
  });

  it('D13: loads verification report tab and distinguishes PASSED, SKIPPED, FAILED, and ERROR', async () => {
    const user = userEvent.setup();
    const snapshot = structuredClone(initialSnapshot);
    vi.spyOn(workspaceApi, 'getSnapshot').mockResolvedValue(snapshot);
    vi.spyOn(workspaceEvents, 'subscribe').mockImplementation(() => () => undefined);
    const report: BackendTaskReport = {
      taskId: snapshot.task.id,
      status: 'READY_FOR_REVIEW',
      summary: '已完成 4 项验证核查',
      changes: [],
      verifications: [
        { command: 'npm run lint', status: 'PASSED' },
        { command: 'npm run e2e', status: 'SKIPPED' },
        { command: 'npm run test:unit', status: 'FAILED', outputSummary: '1 assertion failed' },
        { command: 'cargo test', status: 'ERROR', outputSummary: 'command not found' }
      ],
      risks: ['未执行端到端测试，需人工补充核查']
    };
    const reportSpy = vi.spyOn(workspaceApi, 'getReport').mockResolvedValue(report);

    render(<App />);
    await screen.findByRole('heading', { name: '修复登录接口偶发 500' });

    await user.click(screen.getByRole('tab', { name: /报告/ }));
    await waitFor(() => expect(reportSpy).toHaveBeenCalledWith(snapshot.task.id));

    expect(await screen.findByText('已通过（PASSED）')).toBeInTheDocument();
    expect(screen.getByText('未执行 / 已跳过（SKIPPED）')).toBeInTheDocument();
    expect(screen.getByText('验证失败（FAILED）')).toBeInTheDocument();
    expect(screen.getByText('执行错误（ERROR）')).toBeInTheDocument();
    expect(screen.getByText('npm run e2e')).toBeInTheDocument();
    expect(screen.getByText('未执行端到端测试，需人工补充核查')).toBeInTheDocument();
  });
});
