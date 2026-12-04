import request from 'supertest';
import { createApp } from '../src/app';
import { MemoryStore } from '../src/db/memory';
import type { Role } from '../src/db/types';

type Api = ReturnType<typeof request>;

async function register(api: Api, email: string) {
  const reg = await api.post('/api/v1/auth/register').send({ email, password: 'password123', fullName: 'Test User' });
  expect(reg.status).toBe(201);
  return { token: reg.body.data.accessToken as string, refreshToken: reg.body.data.refreshToken as string, userId: reg.body.data.user.id as string };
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
/** App with a store the test can reach directly (to add members/auditors — there is no accept-invitation API yet). */
function appWithStore() {
  const store = new MemoryStore();
  return { store, api: request(createApp(store)) };
}

describe('tasks — search, filter, sort', () => {
  it('searches by title, filters by priority/assignee/due date, sorts by due date', async () => {
    const { api } = appWithStore();
    const a = await register(api, 's@example.test');
    const org = await makeOrg(api, a.token, 'org-s');
    const project = await makeProject(api, a.token, org);
    await makeTask(api, a.token, project, { title: 'Design homepage', priority: 'high', assigneeId: a.userId, dueDate: '2026-12-20' });
    await makeTask(api, a.token, project, { title: 'Write copy', priority: 'low', dueDate: '2026-12-25' });
    await makeTask(api, a.token, project, { title: 'Design logo', priority: 'high', dueDate: '2026-12-10' });

    const search = await api.get(`/api/v1/projects/${project}/tasks?search=design`).set('Authorization', `Bearer ${a.token}`);
    expect(search.status).toBe(200);
    expect(search.body.data.map((t: { title: string }) => t.title).sort()).toEqual(['Design homepage', 'Design logo']);

    const byPriority = await api.get(`/api/v1/projects/${project}/tasks?priority=low`).set('Authorization', `Bearer ${a.token}`);
    expect(byPriority.body.data).toHaveLength(1);
    expect(byPriority.body.data[0].title).toBe('Write copy');

    const byAssignee = await api.get(`/api/v1/projects/${project}/tasks?assigneeId=${a.userId}`).set('Authorization', `Bearer ${a.token}`);
    expect(byAssignee.body.data).toHaveLength(1);

    const dueBefore = await api.get(`/api/v1/projects/${project}/tasks?dueBefore=2026-12-15`).set('Authorization', `Bearer ${a.token}`);
    expect(dueBefore.body.data.map((t: { title: string }) => t.title)).toEqual(['Design logo']);

    const sorted = await api.get(`/api/v1/projects/${project}/tasks?sortBy=due_date&sortOrder=asc`).set('Authorization', `Bearer ${a.token}`);
    expect(sorted.body.data.map((t: { title: string }) => t.title)).toEqual(['Design logo', 'Design homepage', 'Write copy']);

    const bad = await api.get(`/api/v1/projects/${project}/tasks?priority=nope`).set('Authorization', `Bearer ${a.token}`);
    expect(bad.status).toBe(400);
  });
  it('task detail includes subtasks', async () => {
    const { api } = appWithStore();
    const a = await register(api, 'sub@example.test');
    const org = await makeOrg(api, a.token, 'org-sub');
    const project = await makeProject(api, a.token, org);
    const parent = await makeTask(api, a.token, project, { title: 'Parent task' });
    await makeTask(api, a.token, project, { title: 'Child task', parentTaskId: parent.id });
    const res = await api.get(`/api/v1/tasks/${parent.id}`).set('Authorization', `Bearer ${a.token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.subtasks).toHaveLength(1);
    expect(res.body.data.subtasks[0].title).toBe('Child task');
  });
  it('deletes a task (owner/manager only) and its subtasks', async () => {
    const { store, api } = appWithStore();
    const owner = await register(api, 'del-owner@example.test');
    const memberUser = await register(api, 'del-member@example.test');
    const org = await makeOrg(api, owner.token, 'org-del');
    await store.addMembership(org, memberUser.userId, 'member');
    const project = await makeProject(api, owner.token, org);
    const parent = await makeTask(api, owner.token, project, { title: 'To delete' });
    await makeTask(api, owner.token, project, { title: 'Child of deleted', parentTaskId: parent.id });

    const memberDelete = await api.delete(`/api/v1/tasks/${parent.id}`).set('Authorization', `Bearer ${memberUser.token}`);
    expect(memberDelete.status).toBe(403);

    const res = await api.delete(`/api/v1/tasks/${parent.id}`).set('Authorization', `Bearer ${owner.token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.deleted).toBe(true);
    const gone = await api.get(`/api/v1/tasks/${parent.id}`).set('Authorization', `Bearer ${owner.token}`);
    expect(gone.status).toBe(404);
  });
});

describe('projects — update, delete, search/sort', () => {
  it('updates a project, searches/sorts the list, deletes with cascade', async () => {
    const { store, api } = appWithStore();
    const owner = await register(api, 'p2-owner@example.test');
    const memberUser = await register(api, 'p2-member@example.test');
    const org = await makeOrg(api, owner.token, 'org-p2');
    await store.addMembership(org, memberUser.userId, 'member');
    const alpha = await makeProject(api, owner.token, org, 'Alpha site');
    const beta = await makeProject(api, owner.token, org, 'Beta app');
    const task = await makeTask(api, owner.token, alpha, { title: 'Alpha task' });

    const memberPatch = await api.patch(`/api/v1/organizations/${org}/projects/${alpha}`).set('Authorization', `Bearer ${memberUser.token}`).send({ name: 'Hacked' });
    expect(memberPatch.status).toBe(403);

    const patched = await api.patch(`/api/v1/organizations/${org}/projects/${alpha}`).set('Authorization', `Bearer ${owner.token}`).send({ name: 'Alpha site v2', status: 'archived' });
    expect(patched.status).toBe(200);
    expect(patched.body.data.name).toBe('Alpha site v2');
    expect(patched.body.data.status).toBe('archived');

    const search = await api.get(`/api/v1/organizations/${org}/projects?search=beta`).set('Authorization', `Bearer ${owner.token}`);
    expect(search.body.data).toHaveLength(1);
    expect(search.body.data[0].name).toBe('Beta app');

    const sorted = await api.get(`/api/v1/organizations/${org}/projects?sortBy=name&sortOrder=asc`).set('Authorization', `Bearer ${owner.token}`);
    expect(sorted.body.data.map((p: { name: string }) => p.name)).toEqual(['Alpha site v2', 'Beta app']);

    const memberDelete = await api.delete(`/api/v1/organizations/${org}/projects/${beta}`).set('Authorization', `Bearer ${memberUser.token}`);
    expect(memberDelete.status).toBe(403);

    const deleted = await api.delete(`/api/v1/organizations/${org}/projects/${alpha}`).set('Authorization', `Bearer ${owner.token}`);
    expect(deleted.status).toBe(200);
    const taskGone = await api.get(`/api/v1/tasks/${task.id}`).set('Authorization', `Bearer ${owner.token}`);
    expect(taskGone.status).toBe(404);
  });
  it('rejects an empty project update with 400', async () => {
    const { api } = appWithStore();
    const a = await register(api, 'p2e@example.test');
    const org = await makeOrg(api, a.token, 'org-p2e');
    const project = await makeProject(api, a.token, org);
    const res = await api.patch(`/api/v1/organizations/${org}/projects/${project}`).set('Authorization', `Bearer ${a.token}`).send({});
    expect(res.status).toBe(400);
  });
});

describe('attachments — metadata only', () => {
  it('creates, lists, gets and deletes attachment metadata; validates size/type/name', async () => {
    const { store, api } = appWithStore();
    const owner = await register(api, 'att-owner@example.test');
    const memberUser = await register(api, 'att-member@example.test');
    const org = await makeOrg(api, owner.token, 'org-att');
    await store.addMembership(org, memberUser.userId, 'member');
    const project = await makeProject(api, owner.token, org);
    const task = await makeTask(api, owner.token, project, { title: 'Task with files' });

    const created = await api.post(`/api/v1/tasks/${task.id}/attachments`).set('Authorization', `Bearer ${owner.token}`)
      .send({ fileName: 'brief.pdf', contentType: 'application/pdf', sizeBytes: 12345 });
    expect(created.status).toBe(201);
    expect(created.body.data.storageKey).toContain(task.id);
    expect(created.body.data.fileName).toBe('brief.pdf');
    const attId = created.body.data.id as string;

    const list = await api.get(`/api/v1/tasks/${task.id}/attachments`).set('Authorization', `Bearer ${owner.token}`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);

    const one = await api.get(`/api/v1/tasks/${task.id}/attachments/${attId}`).set('Authorization', `Bearer ${owner.token}`);
    expect(one.status).toBe(200);

    const tooBig = await api.post(`/api/v1/tasks/${task.id}/attachments`).set('Authorization', `Bearer ${owner.token}`)
      .send({ fileName: 'huge.pdf', contentType: 'application/pdf', sizeBytes: 11 * 1024 * 1024 });
    expect(tooBig.status).toBe(400);

    const badType = await api.post(`/api/v1/tasks/${task.id}/attachments`).set('Authorization', `Bearer ${owner.token}`)
      .send({ fileName: 'run.exe', contentType: 'application/x-msdownload', sizeBytes: 100 });
    expect(badType.status).toBe(400);

    const traversal = await api.post(`/api/v1/tasks/${task.id}/attachments`).set('Authorization', `Bearer ${owner.token}`)
      .send({ fileName: '../secret.txt', contentType: 'text/plain', sizeBytes: 100 });
    expect(traversal.status).toBe(400);

    const memberDelete = await api.delete(`/api/v1/tasks/${task.id}/attachments/${attId}`).set('Authorization', `Bearer ${memberUser.token}`);
    expect(memberDelete.status).toBe(403);

    const deleted = await api.delete(`/api/v1/tasks/${task.id}/attachments/${attId}`).set('Authorization', `Bearer ${owner.token}`);
    expect(deleted.status).toBe(200);
    const gone = await api.get(`/api/v1/tasks/${task.id}/attachments/${attId}`).set('Authorization', `Bearer ${owner.token}`);
    expect(gone.status).toBe(404);
  });
  it('a user from another org cannot read attachments (no leak)', async () => {
    const { api } = appWithStore();
    const a = await register(api, 'att-a@example.test');
    const b = await register(api, 'att-b@example.test');
    const org = await makeOrg(api, a.token, 'org-att2');
    const project = await makeProject(api, a.token, org);
    const task = await makeTask(api, a.token, project, { title: 'Private task' });
    const res = await api.get(`/api/v1/tasks/${task.id}/attachments`).set('Authorization', `Bearer ${b.token}`);
    expect([403, 404]).toContain(res.status);
  });
});

describe('rate limiting', () => {
  it('auth routes return 429 RATE_LIMITED after the limit', async () => {
    const store = new MemoryStore();
    const api = request(createApp(store, { authRateLimit: { max: 3, windowMs: 60_000 } }));
    for (let i = 0; i < 3; i++) {
      const r = await api.post('/api/v1/auth/register').send({ email: `rl${i}@example.test`, password: 'password123', fullName: 'RL' });
      expect(r.status).toBe(201);
    }
    const limited = await api.post('/api/v1/auth/register').send({ email: 'rl3@example.test', password: 'password123', fullName: 'RL' });
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(limited.body.success).toBe(false);
  });
  it('API routes return 429 after the limit; /health is not limited', async () => {
    const store = new MemoryStore();
    const api = request(createApp(store, { apiRateLimit: { max: 5, windowMs: 60_000 } }));
    const a = await register(api, 'rl-api@example.test'); // auth route, not counted by the API limiter
    for (let i = 0; i < 5; i++) {
      const r = await api.get('/api/v1/organizations').set('Authorization', `Bearer ${a.token}`);
      expect(r.status).toBe(200);
    }
    const limited = await api.get('/api/v1/organizations').set('Authorization', `Bearer ${a.token}`);
    expect(limited.status).toBe(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    const health = await api.get('/health');
    expect(health.status).toBe(200);
  });
});

describe('refresh-token reuse detection', () => {
  it('reusing a rotated token revokes the whole family', async () => {
    const { api } = appWithStore();
    const { refreshToken } = await register(api, 'reuse@example.test');
    const r1 = await api.post('/api/v1/auth/refresh').send({ refreshToken });
    expect(r1.status).toBe(200);
    const newToken = r1.body.data.refreshToken as string;
    // Replay the old (already rotated) token: reuse detected.
    const replay = await api.post('/api/v1/auth/refresh').send({ refreshToken });
    expect(replay.status).toBe(401);
    // The token issued by that rotation is now dead too — the family was revoked.
    const after = await api.post('/api/v1/auth/refresh').send({ refreshToken: newToken });
    expect(after.status).toBe(401);
  });
  it('a fresh login starts a new family that still refreshes normally', async () => {
    const { api } = appWithStore();
    await register(api, 'reuse2@example.test');
    const login = await api.post('/api/v1/auth/login').send({ email: 'reuse2@example.test', password: 'password123' });
    expect(login.status).toBe(200);
    const r1 = await api.post('/api/v1/auth/refresh').send({ refreshToken: login.body.data.refreshToken });
    expect(r1.status).toBe(200);
  });
});

describe('role checks (Assessment 04)', () => {
  async function setupWithRoles() {
    const { store, api } = appWithStore();
    const owner = await register(api, 'role-owner@example.test');
    const org = await makeOrg(api, owner.token, 'org-roles');
    const add = async (email: string, role: Role) => {
      const u = await register(api, email);
      await store.addMembership(org, u.userId, role);
      return u;
    };
    const manager = await add('role-manager@example.test', 'project_manager');
    const memberUser = await add('role-member@example.test', 'member');
    const auditor = await add('role-auditor@example.test', 'auditor');
    const project = await makeProject(api, owner.token, org);
    return { api, owner, manager, memberUser, auditor, org, project };
  }
  it('member cannot create a project or invite; manager can; auditor is read-only', async () => {
    const { api, manager, memberUser, auditor, org, project } = await setupWithRoles();
    const memberProject = await api.post(`/api/v1/organizations/${org}/projects`).set('Authorization', `Bearer ${memberUser.token}`).send({ name: 'Member project' });
    expect(memberProject.status).toBe(403);
    const managerProject = await api.post(`/api/v1/organizations/${org}/projects`).set('Authorization', `Bearer ${manager.token}`).send({ name: 'Manager project' });
    expect(managerProject.status).toBe(201);

    const memberInvite = await api.post(`/api/v1/organizations/${org}/invitations`).set('Authorization', `Bearer ${memberUser.token}`).send({ email: 'x@example.test', role: 'member' });
    expect(memberInvite.status).toBe(403);

    const auditorTask = await api.post(`/api/v1/projects/${project}/tasks`).set('Authorization', `Bearer ${auditor.token}`).send({ title: 'Auditor task' });
    expect(auditorTask.status).toBe(403);
    const auditorRead = await api.get(`/api/v1/projects/${project}`).set('Authorization', `Bearer ${auditor.token}`);
    expect(auditorRead.status).toBe(200);
    const memberTask = await api.post(`/api/v1/projects/${project}/tasks`).set('Authorization', `Bearer ${memberUser.token}`).send({ title: 'Member task' });
    expect(memberTask.status).toBe(201);
  });
  it('activity can be filtered by entity type and actor', async () => {
    const { api, owner, org, project } = await setupWithRoles();
    await makeTask(api, owner.token, project, { title: 'Activity task' });
    const byType = await api.get(`/api/v1/organizations/${org}/activity?entityType=task`).set('Authorization', `Bearer ${owner.token}`);
    expect(byType.status).toBe(200);
    expect(byType.body.data.length).toBeGreaterThan(0);
    expect(byType.body.data.every((a: { entityType: string }) => a.entityType === 'task')).toBe(true);
    const byActor = await api.get(`/api/v1/organizations/${org}/activity?actorId=${owner.userId}`).set('Authorization', `Bearer ${owner.token}`);
    expect(byActor.body.data.every((a: { actorId: string }) => a.actorId === owner.userId)).toBe(true);
  });
});
