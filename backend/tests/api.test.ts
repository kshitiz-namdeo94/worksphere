import request from 'supertest';
import { createApp } from '../src/app';
import { MemoryStore } from '../src/db/memory';

function app() { return createApp(new MemoryStore()); }

async function registerAndLogin(api: ReturnType<typeof request>, email: string) {
  const reg = await api.post('/api/v1/auth/register').send({ email, password: 'password123', fullName: 'Test User' });
  expect(reg.status).toBe(201);
  return { token: reg.body.data.accessToken as string, refreshToken: reg.body.data.refreshToken as string, userId: reg.body.data.user.id as string };
}
async function makeOrg(api: ReturnType<typeof request>, token: string, slug: string) {
  const res = await api.post('/api/v1/organizations').set('Authorization', `Bearer ${token}`).send({ name: `Org ${slug}`, slug });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}
async function makeProject(api: ReturnType<typeof request>, token: string, orgId: string) {
  const res = await api.post(`/api/v1/organizations/${orgId}/projects`).set('Authorization', `Bearer ${token}`).send({ name: 'Project A' });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}

describe('health', () => {
  it('GET /health returns ok', async () => {
    const res = await request(app()).get('/health');
    expect(res.status).toBe(200);
    expect(res.body.data.status).toBe('ok');
  });
  it('GET /ready reports memory mode without DATABASE_URL', async () => {
    const res = await request(app()).get('/ready');
    expect(res.status).toBe(200);
    expect(res.body.data.db).toBe('memory');
  });
});

describe('auth', () => {
  it('registers and logs in, rejects bad password, rejects bad input', async () => {
    const api = request(app());
    const { token } = await registerAndLogin(api, 'alice@example.test');
    expect(token).toBeTruthy();
    const bad = await api.post('/api/v1/auth/login').send({ email: 'alice@example.test', password: 'wrongpass' });
    expect(bad.status).toBe(401);
    const invalid = await api.post('/api/v1/auth/register').send({ email: 'not-an-email', password: 'short', fullName: '' });
    expect(invalid.status).toBe(400);
    expect(invalid.body.success).toBe(false);
    const me = await api.get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(me.status).toBe(200);
    expect(me.body.data.email).toBe('alice@example.test');
  });
  it('refresh rotates the token and logout revokes it', async () => {
    const api = request(app());
    const { refreshToken } = await registerAndLogin(api, 'bob@example.test');
    const r1 = await api.post('/api/v1/auth/refresh').send({ refreshToken });
    expect(r1.status).toBe(200);
    expect(r1.body.data.refreshToken).not.toBe(refreshToken);
    // Old refresh token must no longer work (rotation)
    const reuse = await api.post('/api/v1/auth/refresh').send({ refreshToken });
    expect(reuse.status).toBe(401);
    // Logout revokes the new token
    const out = await api.post('/api/v1/auth/logout').send({ refreshToken: r1.body.data.refreshToken });
    expect(out.status).toBe(200);
    const after = await api.post('/api/v1/auth/refresh').send({ refreshToken: r1.body.data.refreshToken });
    expect(after.status).toBe(401);
  });
  it('rejects unauthenticated requests', async () => {
    const res = await request(app()).get('/api/v1/organizations');
    expect(res.status).toBe(401);
  });
});

describe('tenant isolation', () => {
  it('a user from Org A cannot read Org B project (403/404, no leak)', async () => {
    const api = request(app());
    const a = await registerAndLogin(api, 'a@example.test');
    const b = await registerAndLogin(api, 'b@example.test');
    const orgA = await makeOrg(api, a.token, 'org-a');
    const projectA = await makeProject(api, a.token, orgA);
    // B is not a member of Org A
    const res = await api.get(`/api/v1/projects/${projectA}`).set('Authorization', `Bearer ${b.token}`);
    expect([403, 404]).toContain(res.status);
    const res2 = await api.get(`/api/v1/organizations/${orgA}`).set('Authorization', `Bearer ${b.token}`);
    expect([403, 404]).toContain(res2.status);
    // A can read it
    const okRes = await api.get(`/api/v1/projects/${projectA}`).set('Authorization', `Bearer ${a.token}`);
    expect(okRes.status).toBe(200);
  });
  it('projects are paginated', async () => {
    const api = request(app());
    const a = await registerAndLogin(api, 'p@example.test');
    const org = await makeOrg(api, a.token, 'org-p');
    await makeProject(api, a.token, org);
    await makeProject(api, a.token, org);
    const res = await api.get(`/api/v1/organizations/${org}/projects?page=1&limit=1`).set('Authorization', `Bearer ${a.token}`);
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.pagination.total).toBe(2);
  });
});

describe('tasks — optimistic locking', () => {
  it('creates a task, updates with correct version, rejects stale version with 409', async () => {
    const api = request(app());
    const a = await registerAndLogin(api, 't@example.test');
    const org = await makeOrg(api, a.token, 'org-t');
    const project = await makeProject(api, a.token, org);
    const created = await api.post(`/api/v1/projects/${project}/tasks`).set('Authorization', `Bearer ${a.token}`).send({ title: 'Do the thing' });
    expect(created.status).toBe(201);
    expect(created.body.data.version).toBe(1);
    const taskId = created.body.data.id as string;
    // Stale update
    const stale = await api.patch(`/api/v1/tasks/${taskId}`).set('Authorization', `Bearer ${a.token}`).send({ title: 'Stale edit', version: 99 });
    expect(stale.status).toBe(409);
    expect(stale.body.error.code).toBe('STALE_TASK_VERSION');
    // Correct update bumps version to 2
    const good = await api.patch(`/api/v1/tasks/${taskId}`).set('Authorization', `Bearer ${a.token}`).send({ title: 'Updated', status: 'in_progress', version: 1 });
    expect(good.status).toBe(200);
    expect(good.body.data.version).toBe(2);
    // Now version 1 is stale again
    const stale2 = await api.patch(`/api/v1/tasks/${taskId}`).set('Authorization', `Bearer ${a.token}`).send({ title: 'Again', version: 1 });
    expect(stale2.status).toBe(409);
    // Comment + activity recorded
    const comment = await api.post(`/api/v1/tasks/${taskId}/comments`).set('Authorization', `Bearer ${a.token}`).send({ body: 'Working on it' });
    expect(comment.status).toBe(201);
    const activity = await api.get(`/api/v1/organizations/${org}/activity`).set('Authorization', `Bearer ${a.token}`);
    expect(activity.status).toBe(200);
    expect(activity.body.data.length).toBeGreaterThan(0);
  });
  it('rejects invalid task input with 400', async () => {
    const api = request(app());
    const a = await registerAndLogin(api, 'v@example.test');
    const org = await makeOrg(api, a.token, 'org-v');
    const project = await makeProject(api, a.token, org);
    const res = await api.post(`/api/v1/projects/${project}/tasks`).set('Authorization', `Bearer ${a.token}`).send({ title: '' });
    expect(res.status).toBe(400);
  });
});
