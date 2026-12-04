import request from 'supertest';
import { createApp } from '../src/app';
import { MemoryStore } from '../src/db/memory';
import type { AnalyticsClient, AnalyticsKind, AnalyticsTaskInput } from '../src/services/analytics';

type Api = ReturnType<typeof request>;

async function register(api: Api, email: string) {
  const reg = await api.post('/api/v1/auth/register').send({ email, password: 'password123', fullName: 'Test User' });
  expect(reg.status).toBe(201);
  return { token: reg.body.data.accessToken as string, userId: reg.body.data.user.id as string };
}
async function makeOrg(api: Api, token: string, slug: string) {
  const res = await api.post('/api/v1/organizations').set('Authorization', `Bearer ${token}`).send({ name: `Org ${slug}`, slug });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}
async function makeProject(api: Api, token: string, orgId: string, name = 'Project A') {
  const res = await api.post(`/api/v1/organizations/${orgId}/projects`).set('Authorization', `Bearer ${token}`).send({ name });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}
async function makeTask(api: Api, token: string, projectId: string, body: Record<string, unknown>) {
  const res = await api.post(`/api/v1/projects/${projectId}/tasks`).set('Authorization', `Bearer ${token}`).send(body);
  expect(res.status).toBe(201);
  return res.body.data as { id: string; version: number; title: string; status: string; updatedAt: string };
}

interface RecordedCall { kind: AnalyticsKind; tasks: AnalyticsTaskInput[]; referenceDate?: string; }

/** Fake analytics client: records every call and returns canned data per kind. */
function recordingClient(canned: Partial<Record<AnalyticsKind, unknown>> = {}) {
  const calls: RecordedCall[] = [];
  const client: AnalyticsClient = {
    async fetchAnalytics(kind, tasks, referenceDate) {
      calls.push({ kind, tasks, referenceDate });
      return canned[kind] ?? { kind, total_tasks: tasks.length };
    },
  };
  return { client, calls };
}

function appWithAnalytics(client?: AnalyticsClient) {
  const store = new MemoryStore();
  return { store, api: request(createApp(store, client ? { analyticsClient: client } : {})) };
}

/** Org A with a project holding a todo, an in-progress and a done task; org B with its own project/task. */
async function setupTwoOrgs(api: Api) {
  const owner = await register(api, 'an-owner@example.test');
  const orgA = await makeOrg(api, owner.token, 'org-an-a');
  const projectA = await makeProject(api, owner.token, orgA);
  const todo = await makeTask(api, owner.token, projectA, { title: 'Todo task', assigneeId: owner.userId, dueDate: '2026-12-20' });
  const doing = await makeTask(api, owner.token, projectA, { title: 'Doing task', status: 'in_progress' });
  const done = await makeTask(api, owner.token, projectA, { title: 'Done task', status: 'done' });

  const otherOwner = await register(api, 'an-other@example.test');
  const orgB = await makeOrg(api, otherOwner.token, 'org-an-b');
  const projectB = await makeProject(api, otherOwner.token, orgB);
  const foreign = await makeTask(api, otherOwner.token, projectB, { title: 'Other org task' });

  return { owner, orgA, projectA, todo, doing, done, orgB, foreign };
}

const KINDS: AnalyticsKind[] = ['project-health', 'workload', 'cycle-time', 'delivery'];

describe('analytics routes', () => {
  it('returns the analytics payload for each kind (happy path via fake client)', async () => {
    const canned: Partial<Record<AnalyticsKind, unknown>> = {
      'project-health': { total_tasks: 3, health: 'healthy' },
      workload: { by_assignee: {} },
      'cycle-time': { count: 1, average_days: 2 },
      delivery: { on_time_rate: 1 },
    };
    const { client } = recordingClient(canned);
    const { api } = appWithAnalytics(client);
    const { owner, orgA } = await setupTwoOrgs(api);

    for (const kind of KINDS) {
      const res = await api.get(`/api/v1/organizations/${orgA}/analytics/${kind}`).set('Authorization', `Bearer ${owner.token}`);
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
      expect(res.body.data).toEqual(canned[kind]);
    }
  });

  it('401 unauthenticated (no token)', async () => {
    const { client } = recordingClient();
    const { api } = appWithAnalytics(client);
    const { orgA } = await setupTwoOrgs(api);
    const res = await api.get(`/api/v1/organizations/${orgA}/analytics/project-health`);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe('UNAUTHORIZED');
  });

  it('403 for a user who is not a member of the org', async () => {
    const { client, calls } = recordingClient();
    const { api } = appWithAnalytics(client);
    const { orgA } = await setupTwoOrgs(api);
    const outsider = await register(api, 'an-outsider@example.test');
    const res = await api.get(`/api/v1/organizations/${orgA}/analytics/workload`).set('Authorization', `Bearer ${outsider.token}`);
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe('FORBIDDEN');
    // The analytics service was never consulted for a non-member.
    expect(calls).toHaveLength(0);
  });

  it('503 ANALYTICS_UNAVAILABLE when the analytics service fails, with no stack trace', async () => {
    const failing: AnalyticsClient = {
      async fetchAnalytics() { throw new Error('ECONNREFUSED'); },
    };
    const { api } = appWithAnalytics(failing);
    const { owner, orgA } = await setupTwoOrgs(api);
    const res = await api.get(`/api/v1/organizations/${orgA}/analytics/cycle-time`).set('Authorization', `Bearer ${owner.token}`);
    expect(res.status).toBe(503);
    expect(res.body.success).toBe(false);
    expect(res.body.error.code).toBe('ANALYTICS_UNAVAILABLE');
    expect(res.body.error.message).toBe('Analytics service is unavailable');
    expect(JSON.stringify(res.body)).not.toContain('ECONNREFUSED');
    expect(res.body.error.stack).toBeUndefined();
  });

  it('sends only this org\'s tasks, with the completed_at proxy from updatedAt', async () => {
    const { client, calls } = recordingClient();
    const { api } = appWithAnalytics(client);
    const { owner, orgA, todo, doing, done, foreign } = await setupTwoOrgs(api);

    const res = await api.get(`/api/v1/organizations/${orgA}/analytics/project-health`).set('Authorization', `Bearer ${owner.token}`);
    expect(res.status).toBe(200);
    expect(calls).toHaveLength(1);
    const sent = calls[0].tasks;

    // Tenant isolation: only org A's tasks, none of org B's.
    expect(sent.map((t) => t.id).sort()).toEqual([todo.id, doing.id, done.id].sort());
    expect(sent.map((t) => t.id)).not.toContain(foreign.id);
    expect(calls[0].kind).toBe('project-health');

    // Mapping: assignee / due date / created date parts.
    const todoSent = sent.find((t) => t.id === todo.id)!;
    expect(todoSent.assignee).toBe(owner.userId);
    expect(todoSent.due_date).toBe('2026-12-20');
    expect(todoSent.completed_at).toBeNull();
    expect(todoSent.created_at).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const doingSent = sent.find((t) => t.id === doing.id)!;
    expect(doingSent.completed_at).toBeNull();

    // completed_at proxy: a done task's completed_at is its updatedAt date part.
    const doneNow = await api.get(`/api/v1/tasks/${done.id}`).set('Authorization', `Bearer ${owner.token}`);
    expect(doneNow.status).toBe(200);
    const doneSent = sent.find((t) => t.id === done.id)!;
    expect(doneSent.completed_at).toBe((doneNow.body.data.updatedAt as string).slice(0, 10));
  });
});
