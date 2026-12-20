import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DeepSeekModelGateway } from '../src/adapters/deepseek-model-gateway.js';
import { FakeModelGateway } from '../src/adapters/fake-model-gateway.js';
import { buildApp } from '../src/app.js';
import { CodeIndexService } from '../src/code-index.js';
import { AppDatabase } from '../src/db.js';
import { WorkspaceManager } from '../src/workspace.js';

const resources: Array<{ close: () => void | Promise<void> }> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const resource of resources.splice(0).reverse()) await resource.close();
});

async function waitForTaskStatus(
  database: AppDatabase,
  taskId: string,
  expected: string[],
  timeoutMs = 5_000
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const status = database.getTask(taskId)?.status;
    if (status && expected.includes(status)) return status;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Task ${taskId} did not reach ${expected.join('/')}`);
}

describe('D01-D12 backend defect regressions', () => {
  it('D01/D02/D04: indexes sourcePath on import, enforces schema, and truncates cyclic call graphs', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ch-reg-d01-'));
    const source = path.join(directory, 'sample');
    await fs.mkdir(source);
    await fs.writeFile(
      path.join(source, 'graph.ts'),
      'export function alpha() { return beta(); }\nexport function beta() { return alpha(); }\n'
    );
    await fs.writeFile(path.join(source, 'helper.py'), 'def py_worker():\n    return 1\n');
    await fs.writeFile(path.join(source, '.env'), 'SECRET_TOKEN=must_not_index\n');

    const db = new AppDatabase(path.join(directory, 'test.sqlite'));
    resources.push(db);
    const app = buildApp({
      database: db,
      workspaceManager: new WorkspaceManager({ root: path.join(directory, 'workspaces') }),
      modelGateway: new FakeModelGateway()
    });
    resources.push(app);

    const projectRes = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      payload: { name: 'sample', sourcePath: source }
    });
    expect(projectRes.statusCode).toBe(201);
    expect(projectRes.headers['x-index-mode']).toBe('structured');
    expect(projectRes.headers['x-index-degraded']).toBe('false');
    const project = projectRes.json<{ id: string }>();

    const tsSymbols = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${project.id}/symbols?q=alpha`
    });
    expect(tsSymbols.statusCode).toBe(200);
    expect(tsSymbols.json<Array<{ path: string; summary: string }>>()).toEqual(
      expect.arrayContaining([expect.objectContaining({ path: 'graph.ts' })])
    );

    const pySymbols = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${project.id}/symbols?q=py_worker`
    });
    expect(pySymbols.statusCode).toBe(200);
    expect(pySymbols.json<Array<{ path: string }>>()).toHaveLength(1);

    const envSymbols = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${project.id}/symbols?q=SECRET_TOKEN`
    });
    expect(envSymbols.statusCode).toBe(200);
    expect(envSymbols.json()).toEqual([]);

    const missingQuery = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${project.id}/symbols`
    });
    expect(missingQuery.statusCode).toBe(400);
    expect(missingQuery.json<{ error: { code: string } }>().error.code).toBe('VALIDATION_ERROR');

    const cyclicCalls = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${project.id}/calls?symbol=alpha&direction=callees&maxDepth=999`
    });
    expect(cyclicCalls.statusCode).toBe(200);
    expect(cyclicCalls.headers['x-truncated']).toBe('true');
    expect(cyclicCalls.headers['x-effective-max-depth']).toBe('10');
    const edges = cyclicCalls.json<Array<{ path: string; summary: string; truncated?: boolean }>>();
    expect(edges.length).toBeGreaterThanOrEqual(2);
    expect(edges.length).toBeLessThanOrEqual(200);
    expect(edges.some((edge) => edge.truncated === true)).toBe(true);
  });

  it('D03: provides paginated v2 task changes while preserving v1 array compatibility', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ch-reg-d03-'));
    const source = path.join(directory, 'repo');
    await fs.mkdir(source);
    await fs.writeFile(path.join(source, 'a.txt'), 'a\n');
    await fs.writeFile(path.join(source, 'b.txt'), 'b\n');

    const db = new AppDatabase(path.join(directory, 'test.sqlite'));
    resources.push(db);
    const app = buildApp({
      database: db,
      workspaceManager: new WorkspaceManager({ root: path.join(directory, 'workspaces') }),
      modelGateway: new FakeModelGateway()
    });
    resources.push(app);

    const project = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        payload: { name: 'repo', sourcePath: source }
      })
    ).json<{ id: string }>();
    const session = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/sessions',
        payload: { projectId: project.id }
      })
    ).json<{ id: string }>();
    const task = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/tasks',
        payload: { projectId: project.id, sessionId: session.id, goal: 'Check changes pagination' }
      })
    ).json<{ id: string }>();
    await waitForTaskStatus(db, task.id, ['READY_FOR_REVIEW']);

    db.replaceFileChanges(task.id, [
      {
        id: randomUUID(),
        taskId: task.id,
        path: 'a.txt',
        status: 'MODIFIED',
        additions: 1,
        deletions: 0,
        patch: '@@ -1 +1 @@\n-a\n+a1',
        decision: 'PENDING'
      },
      {
        id: randomUUID(),
        taskId: task.id,
        path: 'b.txt',
        status: 'MODIFIED',
        additions: 1,
        deletions: 0,
        patch: '@@ -1 +1 @@\n-b\n+b1',
        decision: 'PENDING'
      }
    ]);

    const v1 = await app.inject({ method: 'GET', url: `/api/v1/tasks/${task.id}/changes` });
    expect(v1.statusCode).toBe(200);
    expect(v1.json()).toHaveLength(2);

    const page1 = await app.inject({
      method: 'GET',
      url: `/api/v2/tasks/${task.id}/changes?limit=1&offset=0`
    });
    expect(page1.statusCode).toBe(200);
    expect(page1.json()).toMatchObject({
      total: 2,
      limit: 1,
      offset: 0,
      hasMore: true
    });
    expect(page1.json<{ items: Array<{ path: string }> }>().items).toHaveLength(1);

    const page2 = await app.inject({
      method: 'GET',
      url: `/api/v2/tasks/${task.id}/changes?limit=1&offset=1`
    });
    expect(page2.statusCode).toBe(200);
    expect(page2.json()).toMatchObject({
      total: 2,
      limit: 1,
      offset: 1,
      hasMore: false
    });
    expect(page2.json<{ items: Array<{ path: string }> }>().items).toHaveLength(1);

    const pageEmpty = await app.inject({
      method: 'GET',
      url: `/api/v2/tasks/${task.id}/changes?limit=1&offset=2`
    });
    expect(pageEmpty.statusCode).toBe(200);
    expect(pageEmpty.json()).toMatchObject({
      items: [],
      total: 2,
      limit: 1,
      offset: 2,
      hasMore: false
    });
  }, 15_000);

  it('D07: wires embeddingProvider into semantic-search and degrades gracefully on failure', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ch-reg-d07-'));
    const source = path.join(directory, 'vec');
    await fs.mkdir(source);
    await fs.writeFile(
      path.join(source, 'auth.ts'),
      'export function verifyCredential() { return true; }\n'
    );
    await fs.writeFile(
      path.join(source, 'other.ts'),
      'export function renderCanvas() { return false; }\n'
    );

    let embedCalls = 0;
    let shouldFail = false;
    const gateway = DeepSeekModelGateway.fromEnvironment(
      {
        DEEPSEEK_BASE_URL: 'https://offline.invalid',
        DEEPSEEK_API_KEY: 'TEST_ONLY_SECRET_KEY',
        EMBEDDING_BASE_URL: 'https://embed.invalid',
        EMBEDDING_API_KEY: 'TEST_ONLY_EMBED_KEY',
        EMBEDDING_MODEL: 'text-embedding-test',
        MODEL_MAX_RETRIES: '0'
      },
      {
        fetchImpl: async (url, init) => {
          if (url.includes('/embeddings')) {
            embedCalls += 1;
            if (shouldFail) {
              return new Response('embedding service error', { status: 503 });
            }
            const parsed = JSON.parse(String(init?.body || '{}')) as { input?: string[] };
            const inputs = parsed.input || [];
            const data = inputs.map((text, index) => ({
              index,
              embedding:
                text.includes('verifyCredential') || text.includes('authentication')
                  ? [1, 0, 0]
                  : [0, 1, 0]
            }));
            return new Response(JSON.stringify({ model: 'text-embedding-test', data }), {
              status: 200,
              headers: { 'content-type': 'application/json' }
            });
          }
          return new Response('unexpected', { status: 500 });
        }
      }
    );

    const db = new AppDatabase(path.join(directory, 'test.sqlite'));
    resources.push(db);
    const app = buildApp({
      database: db,
      workspaceManager: new WorkspaceManager({ root: path.join(directory, 'workspaces') }),
      modelGateway: gateway
    });
    resources.push(app);

    const project = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        payload: { name: 'vec', sourcePath: source }
      })
    ).json<{ id: string }>();

    const vectorSearch = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${project.id}/semantic-search?q=authentication`
    });
    expect(vectorSearch.statusCode).toBe(200);
    expect(embedCalls).toBeGreaterThanOrEqual(1);
    const body = vectorSearch.json<{ mode: string; items: Array<{ path: string }> }>();
    expect(body.mode).toBe('vector');
    expect(body.items[0]?.path).toBe('auth.ts');

    shouldFail = true;
    const fallbackSearch = await app.inject({
      method: 'GET',
      url: `/api/v1/projects/${project.id}/semantic-search?q=verifyCredential`
    });
    expect(fallbackSearch.statusCode).toBe(200);
    expect(fallbackSearch.json<{ mode: string }>().mode).toBe('lexical');
  });

  it('D11/D12: blocks unconfirmed browser model calls with 403 and persists sanitized model audits', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ch-reg-d11-'));
    const source = path.join(directory, 'proj');
    await fs.mkdir(source);
    await fs.writeFile(path.join(source, 'README.md'), '# Demo\n');

    const secretKey = 'SK_UNIT_TEST_SECRET_DO_NOT_LEAK';
    let modelFetchCalls = 0;
    const gateway = DeepSeekModelGateway.fromEnvironment(
      {
        DEEPSEEK_BASE_URL: 'https://offline.invalid',
        DEEPSEEK_API_KEY: secretKey,
        MODEL_MAX_RETRIES: '0'
      },
      {
        fetchImpl: async () => {
          modelFetchCalls += 1;
          return new Response('upstream unavailable', { status: 503 });
        }
      }
    );

    const db = new AppDatabase(path.join(directory, 'test.sqlite'));
    resources.push(db);
    const app = buildApp({
      database: db,
      workspaceManager: new WorkspaceManager({ root: path.join(directory, 'workspaces') }),
      modelGateway: gateway
    });
    resources.push(app);

    const project = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/projects',
        payload: { name: 'proj', sourcePath: source }
      })
    ).json<{ id: string }>();
    const session = (
      await app.inject({
        method: 'POST',
        url: '/api/v1/sessions',
        payload: { projectId: project.id }
      })
    ).json<{ id: string }>();

    const blocked = await app.inject({
      method: 'POST',
      url: '/api/v1/tasks',
      headers: { origin: 'http://127.0.0.1:5173' },
      payload: {
        projectId: project.id,
        sessionId: session.id,
        goal: 'Should block without consent'
      }
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json<{ error: { code: string } }>().error.code).toBe('FORBIDDEN');
    expect(modelFetchCalls).toBe(0);

    const allowed = await app.inject({
      method: 'POST',
      url: '/api/v1/tasks',
      headers: {
        origin: 'http://127.0.0.1:5173',
        'x-model-consent': 'confirmed'
      },
      payload: { projectId: project.id, sessionId: session.id, goal: 'Run after user consent' }
    });
    expect(allowed.statusCode).toBe(201);
    const task = allowed.json<{ id: string }>();
    await waitForTaskStatus(db, task.id, ['WAITING_USER', 'FAILED', 'READY_FOR_REVIEW']);
    expect(modelFetchCalls).toBeGreaterThanOrEqual(1);

    const audits = db.getTaskAuditRecords(task.id);
    const modelFailedAudit = audits.find((record) => record.action === 'model.call_failed');
    expect(modelFailedAudit).toBeDefined();
    expect(modelFailedAudit?.after).toMatchObject({
      provider: 'deepseek',
      model: expect.any(String),
      status: 'FAILED'
    });
    expect(JSON.stringify(audits)).not.toContain(secretKey);
  });

  it('D08: returns degraded text-fallback headers when code index build exceeds timeout budget', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ch-reg-d08-'));
    const source = path.join(directory, 'slow');
    await fs.mkdir(source);
    await fs.writeFile(path.join(source, 'index.ts'), 'export const value = 1;\n');

    const db = new AppDatabase(path.join(directory, 'test.sqlite'));
    resources.push(db);
    let timer: ReturnType<typeof setTimeout> | undefined;
    resources.push({
      close: () => {
        if (timer) clearTimeout(timer);
      }
    });
    const originalBuild = CodeIndexService.prototype.build;
    vi.spyOn(CodeIndexService.prototype, 'build').mockImplementation(async function (
      this: CodeIndexService,
      projectId,
      rootDir
    ) {
      await new Promise<void>((resolve) => {
        timer = setTimeout(resolve, 16_000);
        timer.unref();
      });
      return originalBuild.call(this, projectId, rootDir);
    });

    const app = buildApp({
      database: db,
      workspaceManager: new WorkspaceManager({ root: path.join(directory, 'workspaces') }),
      modelGateway: new FakeModelGateway()
    });
    resources.push(app);

    const started = Date.now();
    const res = await app.inject({
      method: 'POST',
      url: '/api/v1/projects',
      payload: { name: 'slow', sourcePath: source }
    });
    const elapsed = Date.now() - started;
    expect(res.statusCode).toBe(201);
    expect(elapsed).toBeLessThan(16_000);
    expect(res.headers['x-index-mode']).toBe('text-fallback');
    expect(res.headers['x-index-degraded']).toBe('true');
  }, 25_000);
});
