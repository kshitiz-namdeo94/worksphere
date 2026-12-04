import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import { createApp } from '../src/app';
import { MemoryStore } from '../src/db/memory';
import type { Store } from '../src/db/types';
import { errorHandler } from '../src/errors';
import { LogEmailProvider, createEmailProvider, isSmtpConfigured, type EmailProvider, type SendEmailInput, type SendEmailResult } from '../src/integrations/email';
import { LocalStorage, createStorageProvider, isS3Configured, type StorageProvider } from '../src/integrations/storage';
import { createJobHandlers, type NotificationJobData } from '../src/jobs/handlers';
import { projectRoutes } from '../src/routes/projects';

// NOTE: the SMTP provider is NOT tested against a real server here —
// there is no SMTP server in this environment and tests must pass
// without external services or credentials. Only the log provider
// (default when SMTP is unconfigured) and fake providers are exercised.
// The SMTP path is covered by code review: short 5s timeouts, env-gated
// selection via isSmtpConfigured(), and outbox recording after send.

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
async function makeProject(api: Api, token: string, orgId: string) {
  const res = await api.post(`/api/v1/organizations/${orgId}/projects`).set('Authorization', `Bearer ${token}`).send({ name: 'Project A' });
  expect(res.status).toBe(201);
  return res.body.data.id as string;
}
async function makeTask(api: Api, token: string, projectId: string, body: Record<string, unknown>) {
  const res = await api.post(`/api/v1/projects/${projectId}/tasks`).set('Authorization', `Bearer ${token}`).send(body);
  expect(res.status).toBe(201);
  return res.body.data as { id: string; version: number; title: string };
}
async function makeAttachment(api: Api, token: string, taskId: string, fileName = 'hello.txt') {
  const res = await api.post(`/api/v1/tasks/${taskId}/attachments`).set('Authorization', `Bearer ${token}`)
    .send({ fileName, contentType: 'text/plain', sizeBytes: 11 });
  expect(res.status).toBe(201);
  return res.body.data as { id: string };
}

/** Mount projectRoutes directly so tests can inject a LocalStorage under a temp dir. */
function routesApp(store: Store, storage: StorageProvider): Api {
  const app = express();
  app.use(express.json());
  app.use('/api/v1', projectRoutes(store, undefined, { storageProvider: storage }));
  app.use(errorHandler);
  return request(app);
}

/** Fake email provider: records sends, never touches a real server. */
class FakeEmailProvider implements EmailProvider {
  sends: SendEmailInput[] = [];
  async send(input: SendEmailInput): Promise<SendEmailResult> {
    this.sends.push(input);
    return { messageId: 'fake-msg-1', delivered: true, mode: 'smtp' };
  }
}

describe('email — log provider and factory', () => {
  it('LogEmailProvider records exactly once for the same idempotencyKey and never claims delivery', async () => {
    const store = new MemoryStore();
    const provider = new LogEmailProvider(store);
    const input = { to: 'a@example.test', subject: 'Hi', text: 'hello', idempotencyKey: 'email-key-1' };
    const first = await provider.send(input);
    const second = await provider.send(input);
    expect(first).toEqual({ messageId: expect.any(String), delivered: false, mode: 'log' });
    expect(second.delivered).toBe(false);
    expect(second.mode).toBe('log');
    const outbox = await store.listEmailOutbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ idempotencyKey: 'email-key-1', to: 'a@example.test', subject: 'Hi', mode: 'log' });
  });

  it('factory picks the log provider when SMTP is not configured', () => {
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
    expect(isSmtpConfigured()).toBe(false);
    expect(createEmailProvider(new MemoryStore())).toBeInstanceOf(LogEmailProvider);
    expect(isS3Configured()).toBe(false);
    expect(createStorageProvider()).toBeInstanceOf(LocalStorage);
  });
});

describe('email — worker notification handler', () => {
  it('sends via the injected provider once and records the result; a second processing does not send again', async () => {
    const store = new MemoryStore();
    const recipient = await store.createUser('recipient@example.test', 'hash', 'Recipient');
    const fake = new FakeEmailProvider();
    const handlers = createJobHandlers(store, { emailProvider: fake });
    const data: NotificationJobData = {
      organizationId: 'org-1', projectId: 'proj-1', taskId: 'task-1', actorId: 'actor-1',
      event: 'task_created', recipientUserId: recipient.id,
      title: 'New task assigned: Build it', body: 'You were assigned "Build it".',
      idempotencyKey: `notif:task:task-1:v1:task_created:${recipient.id}`,
    };
    await handlers.notification({ ...data }, { id: 'job-1', name: 'notification', attemptsMade: 1 });
    // Same job redelivered (e.g. after a retry): no second notification, no second email.
    await handlers.notification({ ...data }, { id: 'job-2', name: 'notification', attemptsMade: 2 });
    expect(fake.sends).toHaveLength(1);
    expect(fake.sends[0]).toMatchObject({ to: 'recipient@example.test', idempotencyKey: `${data.idempotencyKey}:email` });
    expect(await store.listNotificationsForUser(recipient.id)).toHaveLength(1);
    const outbox = await store.listEmailOutbox();
    expect(outbox).toHaveLength(1);
    expect(outbox[0].idempotencyKey).toBe(`${data.idempotencyKey}:email`);
  });

  it('default handlers (no provider injected) still work and log-record the email when SMTP is unconfigured', async () => {
    const store = new MemoryStore();
    const recipient = await store.createUser('default@example.test', 'hash', 'Default');
    const handlers = createJobHandlers(store);
    const data: NotificationJobData = {
      organizationId: 'org-1', projectId: 'proj-1', taskId: 'task-2', actorId: 'actor-1',
      event: 'comment_added', recipientUserId: recipient.id,
      title: 'New comment', body: 'a comment body',
      idempotencyKey: `notif:task:task-2:v1:comment_added:${recipient.id}`,
    };
    const result = await handlers.notification({ ...data }, { id: 'job-1', name: 'notification', attemptsMade: 1 });
    expect(result).toMatchObject({ stored: true, email: 'logged' });
    expect(await store.listEmailOutbox()).toHaveLength(1);
    expect((await store.listEmailOutbox())[0].mode).toBe('log');
  });

  it('skips email when the recipient has no user record, but keeps the in-app notification', async () => {
    const store = new MemoryStore();
    const fake = new FakeEmailProvider();
    const handlers = createJobHandlers(store, { emailProvider: fake });
    const data: NotificationJobData = {
      organizationId: 'org-1', projectId: 'proj-1', taskId: 'task-3', actorId: 'actor-1',
      event: 'task_updated', recipientUserId: 'missing-user-id',
      title: 'Task updated', body: 'updated',
      idempotencyKey: 'notif:task:task-3:v1:task_updated:missing-user-id',
    };
    await handlers.notification({ ...data }, { id: 'job-1', name: 'notification', attemptsMade: 1 });
    expect(fake.sends).toHaveLength(0);
    expect(await store.listNotificationsForUser('missing-user-id')).toHaveLength(1);
    expect(await store.listEmailOutbox()).toHaveLength(0);
  });
});

describe('object storage — attachment bytes', () => {
  let tmpDir: string;
  let storage: LocalStorage;
  let store: MemoryStore;
  let api: Api;
  let routes: Api;
  let owner: { token: string; userId: string };
  let memberUser: { token: string; userId: string };
  let outsider: { token: string; userId: string };
  let task: { id: string; version: number; title: string };

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'worksphere-storage-'));
    storage = new LocalStorage(tmpDir);
    store = new MemoryStore();
    api = request(createApp(store));
    routes = routesApp(store, storage);
    owner = await register(api, 'st-owner@example.test');
    memberUser = await register(api, 'st-member@example.test');
    outsider = await register(api, 'st-outsider@example.test');
    const org = await makeOrg(api, owner.token, 'org-storage');
    await store.addMembership(org, memberUser.userId, 'member');
    const project = await makeProject(api, owner.token, org);
    task = await makeTask(api, owner.token, project, { title: 'Task with bytes' });
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('upload then download round-trips the exact bytes via LocalStorage', async () => {
    const att = await makeAttachment(api, owner.token, task.id, 'hello.txt');
    const bytes = Buffer.from('hello worksphere exact bytes 123');
    const up = await routes.post(`/api/v1/tasks/${task.id}/attachments/${att.id}/upload`)
      .set('Authorization', `Bearer ${owner.token}`)
      .attach('file', bytes, 'hello.txt');
    expect(up.status).toBe(200);
    expect(up.body.data.storageKey).toBe(`attachments/${task.id}/${att.id}-hello.txt`);
    expect(up.body.data.sizeBytes).toBe(bytes.length);
    expect(up.body.data.contentType).toBe('text/plain');
    expect(await storage.exists(`attachments/${task.id}/${att.id}-hello.txt`)).toBe(true);

    const down = await routes.get(`/api/v1/tasks/${task.id}/attachments/${att.id}/download`)
      .set('Authorization', `Bearer ${owner.token}`);
    expect(down.status).toBe(200);
    expect(down.headers['content-type']).toContain('text/plain');
    expect(down.headers['content-disposition']).toContain('attachment');
    expect(down.headers['content-disposition']).toContain('hello.txt');
    expect(down.text).toBe(bytes.toString('utf8'));

    // A member may upload too (same rule as metadata creation).
    const att2 = await makeAttachment(api, owner.token, task.id, 'member.txt');
    const up2 = await routes.post(`/api/v1/tasks/${task.id}/attachments/${att2.id}/upload`)
      .set('Authorization', `Bearer ${memberUser.token}`)
      .attach('file', Buffer.from('member bytes'), 'member.txt');
    expect(up2.status).toBe(200);
  });

  it('oversize (>10MB) and disallowed type are 400', async () => {
    const att = await makeAttachment(api, owner.token, task.id, 'big.txt');
    const tooBig = await routes.post(`/api/v1/tasks/${task.id}/attachments/${att.id}/upload`)
      .set('Authorization', `Bearer ${owner.token}`)
      .attach('file', Buffer.alloc(10 * 1024 * 1024 + 1, 'a'), 'big.txt');
    expect(tooBig.status).toBe(400);
    expect(tooBig.body.error.code).toBe('ATTACHMENT_TOO_LARGE');

    const att2 = await makeAttachment(api, owner.token, task.id, 'run.exe');
    const badType = await routes.post(`/api/v1/tasks/${task.id}/attachments/${att2.id}/upload`)
      .set('Authorization', `Bearer ${owner.token}`)
      .attach('file', Buffer.from('MZ'), { filename: 'run.exe', contentType: 'application/x-msdownload' });
    expect(badType.status).toBe(400);
    expect(badType.body.error.code).toBe('UNSUPPORTED_FILE_TYPE');
  });

  it('non-member gets 403/404 on upload and download; missing attachment is 404', async () => {
    const att = await makeAttachment(api, owner.token, task.id, 'hello.txt');
    const up = await routes.post(`/api/v1/tasks/${task.id}/attachments/${att.id}/upload`)
      .set('Authorization', `Bearer ${outsider.token}`)
      .attach('file', Buffer.from('nope'), 'hello.txt');
    expect([403, 404]).toContain(up.status);
    const down = await routes.get(`/api/v1/tasks/${task.id}/attachments/${att.id}/download`)
      .set('Authorization', `Bearer ${outsider.token}`);
    expect([403, 404]).toContain(down.status);
    const missing = await routes.get(`/api/v1/tasks/${task.id}/attachments/00000000-0000-0000-0000-000000000000/download`)
      .set('Authorization', `Bearer ${owner.token}`);
    expect(missing.status).toBe(404);
  });

  it('download of a metadata-only attachment is 404 ATTACHMENT_BYTES_NOT_FOUND', async () => {
    const att = await makeAttachment(api, owner.token, task.id, 'hello.txt');
    const down = await routes.get(`/api/v1/tasks/${task.id}/attachments/${att.id}/download`)
      .set('Authorization', `Bearer ${owner.token}`);
    expect(down.status).toBe(404);
    expect(down.body.error.code).toBe('ATTACHMENT_BYTES_NOT_FOUND');
  });

  it('deleting attachment metadata also deletes the stored bytes (best-effort)', async () => {
    const att = await makeAttachment(api, owner.token, task.id, 'hello.txt');
    const key = `attachments/${task.id}/${att.id}-hello.txt`;
    const up = await routes.post(`/api/v1/tasks/${task.id}/attachments/${att.id}/upload`)
      .set('Authorization', `Bearer ${owner.token}`)
      .attach('file', Buffer.from('to be deleted'), 'hello.txt');
    expect(up.status).toBe(200);
    expect(await storage.exists(key)).toBe(true);
    const del = await routes.delete(`/api/v1/tasks/${task.id}/attachments/${att.id}`)
      .set('Authorization', `Bearer ${owner.token}`);
    expect(del.status).toBe(200);
    expect(await storage.exists(key)).toBe(false);
    const gone = await routes.get(`/api/v1/tasks/${task.id}/attachments/${att.id}`)
      .set('Authorization', `Bearer ${owner.token}`);
    expect(gone.status).toBe(404);
  });
});
