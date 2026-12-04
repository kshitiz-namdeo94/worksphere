import request from 'supertest';
import { createApp } from '../src/app';
import { MemoryStore } from '../src/db/memory';
import { createJobHandlers, type NotificationJobData } from '../src/jobs/handlers';
import { InMemoryQueue, createJobQueue } from '../src/jobs/queues';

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
  return res.body.data as { id: string; version: number; title: string };
}
async function waitFor(fn: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('waitFor timed out');
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('in-memory queue — dedup and retries', () => {
  it('(a) enqueueing the same jobId twice processes the job exactly once', async () => {
    let runs = 0;
    const q = new InMemoryQueue({ ping: async () => { runs += 1; } });
    const first = await q.enqueue('notifications', 'ping', {}, { jobId: 'job-1' });
    const second = await q.enqueue('notifications', 'ping', {}, { jobId: 'job-1' });
    expect(first).toEqual({ id: 'job-1', deduped: false });
    expect(second).toEqual({ id: 'job-1', deduped: true });
    await waitFor(() => runs === 1);
    await sleep(200);
    expect(runs).toBe(1);
    expect(await q.getCounts('notifications')).toEqual({ waiting: 0, active: 0, completed: 1, failed: 0, delayed: 0 });
    await q.close();
  });

  it('(b) a handler that fails twice then succeeds is retried; an always-failing handler ends up failed after 3 attempts', async () => {
    let flakyCalls = 0;
    const q = new InMemoryQueue({
      flaky: async () => { flakyCalls += 1; if (flakyCalls < 3) throw new Error('boom'); },
      broken: async () => { throw new Error('always broken'); },
    });
    await q.enqueue('notifications', 'flaky', {}, { jobId: 'flaky-1', attempts: 3 });
    await q.enqueue('notifications', 'broken', {}, { jobId: 'broken-1', attempts: 3 });
    await waitFor(async () => (await q.getCounts('notifications')).completed === 1);
    expect(flakyCalls).toBe(3);
    await waitFor(async () => (await q.listFailed('notifications')).length === 1);
    const failed = await q.listFailed('notifications');
    expect(failed[0].id).toBe('broken-1');
    expect(failed[0].attemptsMade).toBe(3);
    expect(failed[0].state).toBe('failed');
    expect(failed[0].failedReason).toBe('always broken');
    expect(await q.getCounts('notifications')).toEqual({ waiting: 0, active: 0, completed: 1, failed: 1, delayed: 0 });
    await q.close();
  });
});

describe('notification jobs — dedup, retry endpoint, auth', () => {
  it('(d) the same notification job processed twice creates exactly ONE notification record', async () => {
    const store = new MemoryStore();
    const queue = createJobQueue(store);
    const data: NotificationJobData = {
      organizationId: 'org-1', projectId: 'proj-1', taskId: 'task-1', actorId: 'actor-1',
      event: 'task_created', recipientUserId: 'user-1',
      title: 'New task assigned: Build it', body: 'You were assigned "Build it".',
      idempotencyKey: 'notif:task:task-1:v1:task_created:user-1',
    };
    const first = await queue.enqueue('notifications', 'notification', { ...data }, { jobId: data.idempotencyKey });
    const second = await queue.enqueue('notifications', 'notification', { ...data }, { jobId: data.idempotencyKey });
    expect(first.deduped).toBe(false);
    expect(second.deduped).toBe(true);
    await waitFor(async () => (await store.listNotificationsForUser('user-1')).length === 1);
    // Simulate the same job being redelivered/processed twice more (e.g. after a retry).
    const handlers = createJobHandlers(store);
    await handlers.notification({ ...data }, { id: 'redelivery-1', name: 'notification', attemptsMade: 2 });
    await handlers.notification({ ...data }, { id: 'redelivery-2', name: 'notification', attemptsMade: 3 });
    await sleep(100);
    expect(await store.listNotificationsForUser('user-1')).toHaveLength(1);
    await queue.close();
  });

  it('(c) POST retry re-queues a failed job and it then succeeds', async () => {
    const store = new MemoryStore();
    const handlers = createJobHandlers(store);
    let failJobs = true;
    const jobQueue = new InMemoryQueue({
      notification: async (data, job) => {
        if (failJobs) throw new Error('downstream unavailable');
        return handlers.notification(data, job);
      },
      reminder: handlers.reminder,
    });
    const api = request(createApp(store, { jobQueue }));
    const owner = await register(api, 'retry-owner@example.test');
    const assignee = await register(api, 'retry-assignee@example.test');
    const org = await makeOrg(api, owner.token, 'org-retry');
    await store.addMembership(org, assignee.userId, 'member');
    const project = await makeProject(api, owner.token, org);
    await makeTask(api, owner.token, project, { title: 'Retry me', assigneeId: assignee.userId });

    // The notification job fails 3 times and lands in the failed list.
    let failedId = '';
    await waitFor(async () => {
      const res = await api.get(`/api/v1/organizations/${org}/jobs`).set('Authorization', `Bearer ${owner.token}`);
      const failed = res.body.data.failed.notifications as Array<{ id: string }>;
      if (failed.length === 1) { failedId = failed[0].id; return true; }
      return false;
    });
    expect(failedId).toContain('notif:task:');

    // Unknown queue is a 400; unknown job is a 404.
    const badQueue = await api.post(`/api/v1/organizations/${org}/jobs/${failedId}/retry`).set('Authorization', `Bearer ${owner.token}`).send({ queue: 'nope' });
    expect(badQueue.status).toBe(400);
    const missing = await api.post(`/api/v1/organizations/${org}/jobs/does-not-exist/retry`).set('Authorization', `Bearer ${owner.token}`).send({});
    expect(missing.status).toBe(404);

    failJobs = false;
    const retry = await api.post(`/api/v1/organizations/${org}/jobs/${failedId}/retry`).set('Authorization', `Bearer ${owner.token}`).send({ queue: 'notifications' });
    expect(retry.status).toBe(200);
    expect(retry.body.data.retried).toBe(true);
    await waitFor(async () => (await store.listNotificationsForUser(assignee.userId)).length === 1);
    const after = await api.get(`/api/v1/organizations/${org}/jobs`).set('Authorization', `Bearer ${owner.token}`);
    expect(after.body.data.queues.notifications.completed).toBe(1);
    expect(after.body.data.failed.notifications).toHaveLength(0);
    await jobQueue.close();
  });

  it('(e) unauthenticated (401) and non-member (403) cannot list or retry jobs; a plain member cannot either', async () => {
    const store = new MemoryStore();
    const api = request(createApp(store));
    const owner = await register(api, 'jobs-owner@example.test');
    const memberUser = await register(api, 'jobs-member@example.test');
    const outsider = await register(api, 'jobs-outsider@example.test');
    const org = await makeOrg(api, owner.token, 'org-jobs');
    await store.addMembership(org, memberUser.userId, 'member');

    const noAuthList = await api.get(`/api/v1/organizations/${org}/jobs`);
    expect(noAuthList.status).toBe(401);
    const noAuthRetry = await api.post(`/api/v1/organizations/${org}/jobs/some-job/retry`).send({});
    expect(noAuthRetry.status).toBe(401);

    const outsiderList = await api.get(`/api/v1/organizations/${org}/jobs`).set('Authorization', `Bearer ${outsider.token}`);
    expect(outsiderList.status).toBe(403);
    const outsiderRetry = await api.post(`/api/v1/organizations/${org}/jobs/some-job/retry`).set('Authorization', `Bearer ${outsider.token}`).send({});
    expect(outsiderRetry.status).toBe(403);

    const memberList = await api.get(`/api/v1/organizations/${org}/jobs`).set('Authorization', `Bearer ${memberUser.token}`);
    expect(memberList.status).toBe(403);
    const memberRetry = await api.post(`/api/v1/organizations/${org}/jobs/some-job/retry`).set('Authorization', `Bearer ${memberUser.token}`).send({});
    expect(memberRetry.status).toBe(403);

    const ownerList = await api.get(`/api/v1/organizations/${org}/jobs`).set('Authorization', `Bearer ${owner.token}`);
    expect(ownerList.status).toBe(200);
    expect(ownerList.body.data.queues.notifications).toBeDefined();
    expect(ownerList.body.data.queues.reminders).toBeDefined();
    expect(ownerList.body.data.failed).toBeDefined();
  });

  it('a task due today enqueues a delayed reminder job', async () => {
    const store = new MemoryStore();
    const api = request(createApp(store));
    const owner = await register(api, 'rem-owner@example.test');
    const assignee = await register(api, 'rem-assignee@example.test');
    const org = await makeOrg(api, owner.token, 'org-rem');
    await store.addMembership(org, assignee.userId, 'member');
    const project = await makeProject(api, owner.token, org);
    const today = new Date().toISOString().slice(0, 10);
    await makeTask(api, owner.token, project, { title: 'Due today', assigneeId: assignee.userId, dueDate: today });
    const res = await api.get(`/api/v1/organizations/${org}/jobs`).set('Authorization', `Bearer ${owner.token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.queues.reminders.delayed).toBe(1);
  });

  it('(f) CAPSTONE: two successive updates enqueue at most one notification per version/event — no duplicates on retry/redelivery', async () => {
    const store = new MemoryStore();
    const jobQueue = createJobQueue(store);
    const api = request(createApp(store, { jobQueue }));
    const owner = await register(api, 'cap-owner@example.test');
    const assignee = await register(api, 'cap-assignee@example.test');
    const org = await makeOrg(api, owner.token, 'org-cap');
    await store.addMembership(org, assignee.userId, 'member');
    const project = await makeProject(api, owner.token, org);
    const task = await makeTask(api, owner.token, project, { title: 'Capstone task', assigneeId: assignee.userId });

    const patch1 = await api.patch(`/api/v1/tasks/${task.id}`).set('Authorization', `Bearer ${owner.token}`).send({ version: 1, status: 'in_progress' });
    expect(patch1.status).toBe(200);
    const patch2 = await api.patch(`/api/v1/tasks/${task.id}`).set('Authorization', `Bearer ${owner.token}`).send({ version: 2, status: 'done' });
    expect(patch2.status).toBe(200);

    // 1 created + 1 per update version = 3 total; exactly 2 task_updated.
    await waitFor(async () => (await store.listNotificationsForUser(assignee.userId)).length === 3);
    const notes = await store.listNotificationsForUser(assignee.userId);
    expect(notes.filter((n) => n.type === 'task_updated')).toHaveLength(2);
    expect(new Set(notes.map((n) => n.idempotencyKey)).size).toBe(3);

    // Simulate the v2 update job being retried/redelivered: re-enqueueing
    // the same event and re-running its handler must not add a notification.
    const redelivered: NotificationJobData = {
      organizationId: org, projectId: project, taskId: task.id, actorId: owner.userId,
      event: 'task_updated', recipientUserId: assignee.userId,
      title: 'Task updated: Capstone task', body: '"Capstone task" was updated.',
      idempotencyKey: `notif:task:${task.id}:v2:task_updated:${assignee.userId}`,
    };
    const again = await jobQueue.enqueue('notifications', 'notification', { ...redelivered }, { jobId: redelivered.idempotencyKey });
    expect(again.deduped).toBe(true);
    const handlers = createJobHandlers(store);
    await handlers.notification({ ...redelivered }, { id: 'redelivery', name: 'notification', attemptsMade: 2 });
    await sleep(100);
    expect(await store.listNotificationsForUser(assignee.userId)).toHaveLength(3);
    await jobQueue.close();
  });
});
