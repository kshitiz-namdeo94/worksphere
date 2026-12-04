import { createHmac } from 'node:crypto';
import http, { type Server } from 'node:http';
import request from 'supertest';
import { createApp } from '../src/app';
import { MemoryStore } from '../src/db/memory';
import { signWebhook, verifyWebhook } from '../src/integrations/webhooks';
import { createJobHandlers } from '../src/jobs/handlers';

type Api = ReturnType<typeof request>;

const INBOUND_SECRET = 'test-inbound-secret-do-not-use-in-production';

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
async function waitFor(fn: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('waitFor timed out');
}

interface Received { headers: Record<string, string | string[] | undefined>; body: string; }
function startReceiver(status: number): Promise<{ server: Server; received: Received[]; url: string; attempts: () => number }> {
  const received: Received[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks).toString('utf8') });
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end('{"ok":true}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as { port: number }).port;
      resolve({ server, received, url: `http://127.0.0.1:${port}/hook`, attempts: () => received.length });
    });
  });
}
async function stop(server: Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

describe('webhook crypto helpers', () => {
  it('sign/verify round-trips, accepts the sha256= prefix, and rejects tampering', () => {
    const secret = 'whsec-test-secret';
    const body = Buffer.from('{"id":"evt-1","type":"task.created"}', 'utf8');
    const hex = signWebhook(secret, body);
    expect(hex).toMatch(/^[0-9a-f]{64}$/);
    expect(verifyWebhook(secret, body, hex)).toBe(true);
    expect(verifyWebhook(secret, body, `sha256=${hex}`)).toBe(true);
    expect(verifyWebhook(secret, Buffer.from('{"id":"evt-1","type":"task.created","x":1}', 'utf8'), `sha256=${hex}`)).toBe(false);
    expect(verifyWebhook(secret, body, `sha256=${signWebhook('wrong-secret', body)}`)).toBe(false);
    expect(verifyWebhook(secret, body, undefined)).toBe(false);
    expect(verifyWebhook(secret, body, 'not-hex!!')).toBe(false);
  });
});

describe('webhook-delivery handler (injectable fetch)', () => {
  it('POSTs the signed event and throws on non-2xx so the queue retries', async () => {
    const store = new MemoryStore();
    const webhook = await store.createWebhook({
      organizationId: 'org-1', url: 'http://127.0.0.1:9/hook',
      events: ['task.created'], secret: 'whsec-handler-test',
    });
    const event = {
      id: 'evt-handler-1', type: 'task.created' as const, organizationId: 'org-1',
      projectId: 'proj-1', taskId: 'task-1', actorId: 'actor-1',
      at: new Date().toISOString(), data: { taskId: 'task-1', title: 'T', status: 'todo', version: 1 },
    };
    const calls: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const okFetch = (async (url: string, init: { headers: Record<string, string>; body: Buffer }) => {
      calls.push({ url, headers: init.headers, body: init.body.toString('utf8') });
      return { ok: true, status: 200 };
    }) as unknown as typeof fetch;
    const handlers = createJobHandlers(store, { fetchImpl: okFetch });
    const result = await handlers['webhook-delivery'](
      { webhookId: webhook.id, event, idempotencyKey: `webhook:${webhook.id}:${event.id}` },
      { id: 'job-1', name: 'webhook-delivery', attemptsMade: 1 },
    );
    expect(result).toEqual({ delivered: true, status: 200 });
    expect(calls).toHaveLength(1);
    expect(calls[0].headers['X-WorkSphere-Event-Id']).toBe('evt-handler-1');
    expect(calls[0].headers['Content-Type']).toBe('application/json');
    expect(verifyWebhook(webhook.secret, Buffer.from(calls[0].body, 'utf8'), calls[0].headers['X-WorkSphere-Signature'])).toBe(true);

    const failingFetch = (async () => ({ ok: false, status: 500 })) as unknown as typeof fetch;
    const failingHandlers = createJobHandlers(store, { fetchImpl: failingFetch });
    await expect(failingHandlers['webhook-delivery'](
      { webhookId: webhook.id, event, idempotencyKey: `webhook:${webhook.id}:${event.id}` },
      { id: 'job-2', name: 'webhook-delivery', attemptsMade: 1 },
    )).rejects.toThrow('status 500');
  });
});

describe('outbound webhooks — CRUD', () => {
  it('owner creates (secret returned once), lists without the secret, and deletes; non-owners are refused; bad input is 400', async () => {
    const store = new MemoryStore();
    const api = request(createApp(store));
    const owner = await register(api, 'wh-owner@example.test');
    const memberUser = await register(api, 'wh-member@example.test');
    const outsider = await register(api, 'wh-outsider@example.test');
    const org = await makeOrg(api, owner.token, 'org-wh');
    await store.addMembership(org, memberUser.userId, 'member');

    const noAuth = await api.post(`/api/v1/organizations/${org}/webhooks`).send({ url: 'http://127.0.0.1:9/hook', events: ['task.created'] });
    expect(noAuth.status).toBe(401);

    const memberCreate = await api.post(`/api/v1/organizations/${org}/webhooks`).set('Authorization', `Bearer ${memberUser.token}`).send({ url: 'http://127.0.0.1:9/hook', events: ['task.created'] });
    expect(memberCreate.status).toBe(403);
    const outsiderCreate = await api.post(`/api/v1/organizations/${org}/webhooks`).set('Authorization', `Bearer ${outsider.token}`).send({ url: 'http://127.0.0.1:9/hook', events: ['task.created'] });
    expect(outsiderCreate.status).toBe(403);

    const badUrl = await api.post(`/api/v1/organizations/${org}/webhooks`).set('Authorization', `Bearer ${owner.token}`).send({ url: 'ftp://example.test/hook', events: ['task.created'] });
    expect(badUrl.status).toBe(400);
    const notUrl = await api.post(`/api/v1/organizations/${org}/webhooks`).set('Authorization', `Bearer ${owner.token}`).send({ url: 'not-a-url', events: ['task.created'] });
    expect(notUrl.status).toBe(400);
    const emptyEvents = await api.post(`/api/v1/organizations/${org}/webhooks`).set('Authorization', `Bearer ${owner.token}`).send({ url: 'http://127.0.0.1:9/hook', events: [] });
    expect(emptyEvents.status).toBe(400);
    const badEvent = await api.post(`/api/v1/organizations/${org}/webhooks`).set('Authorization', `Bearer ${owner.token}`).send({ url: 'http://127.0.0.1:9/hook', events: ['task.created', 'nope'] });
    expect(badEvent.status).toBe(400);

    const created = await api.post(`/api/v1/organizations/${org}/webhooks`).set('Authorization', `Bearer ${owner.token}`).send({ url: 'http://127.0.0.1:9/hook', events: ['task.created'] });
    expect(created.status).toBe(201);
    expect(typeof created.body.data.secret).toBe('string');
    expect(created.body.data.secret.length).toBeGreaterThan(20);
    const webhookId = created.body.data.id as string;

    const memberList = await api.get(`/api/v1/organizations/${org}/webhooks`).set('Authorization', `Bearer ${memberUser.token}`);
    expect(memberList.status).toBe(403);
    const list = await api.get(`/api/v1/organizations/${org}/webhooks`).set('Authorization', `Bearer ${owner.token}`);
    expect(list.status).toBe(200);
    expect(list.body.data).toHaveLength(1);
    expect(list.body.data[0].id).toBe(webhookId);
    expect(list.body.data[0].secret).toBeUndefined();
    expect(Object.keys(list.body.data[0])).not.toContain('secret');

    const memberDelete = await api.delete(`/api/v1/organizations/${org}/webhooks/${webhookId}`).set('Authorization', `Bearer ${memberUser.token}`);
    expect(memberDelete.status).toBe(403);
    const deleted = await api.delete(`/api/v1/organizations/${org}/webhooks/${webhookId}`).set('Authorization', `Bearer ${owner.token}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body.data.deleted).toBe(true);
    const listAfter = await api.get(`/api/v1/organizations/${org}/webhooks`).set('Authorization', `Bearer ${owner.token}`);
    expect(listAfter.body.data).toHaveLength(0);
    const deleteAgain = await api.delete(`/api/v1/organizations/${org}/webhooks/${webhookId}`).set('Authorization', `Bearer ${owner.token}`);
    expect(deleteAgain.status).toBe(404);
  });
});

describe('outbound webhooks — delivery', () => {
  it('task created/updated, comment added and task deleted each POST a signed event to the subscriber', async () => {
    const receiver = await startReceiver(200);
    try {
      const store = new MemoryStore();
      const api = request(createApp(store));
      const owner = await register(api, 'dl-owner@example.test');
      const org = await makeOrg(api, owner.token, 'org-dl');
      const project = await makeProject(api, owner.token, org);

      const created = await api.post(`/api/v1/organizations/${org}/webhooks`).set('Authorization', `Bearer ${owner.token}`)
        .send({ url: receiver.url, events: ['task.created', 'task.updated', 'task.deleted', 'comment.added'] });
      expect(created.status).toBe(201);
      const secret = created.body.data.secret as string;

      const taskRes = await api.post(`/api/v1/projects/${project}/tasks`).set('Authorization', `Bearer ${owner.token}`).send({ title: 'Deliver me' });
      expect(taskRes.status).toBe(201);
      const taskId = taskRes.body.data.id as string;

      await waitFor(() => receiver.received.length >= 1);
      const first = JSON.parse(receiver.received[0].body) as Record<string, unknown>;
      expect(first.type).toBe('task.created');
      expect(first.organizationId).toBe(org);
      expect(first.projectId).toBe(project);
      expect(first.taskId).toBe(taskId);
      expect(first.actorId).toBe(owner.userId);
      expect((first.data as Record<string, unknown>).title).toBe('Deliver me');
      expect(receiver.received[0].headers['x-worksphere-event-id']).toBe(first.id);
      const sig = receiver.received[0].headers['x-worksphere-signature'] as string;
      expect(sig.startsWith('sha256=')).toBe(true);
      expect(verifyWebhook(secret, Buffer.from(receiver.received[0].body, 'utf8'), sig)).toBe(true);
      // Tampering with the received body makes verification fail.
      expect(verifyWebhook(secret, Buffer.from(`${receiver.received[0].body} `, 'utf8'), sig)).toBe(false);
      expect(signWebhook(secret, Buffer.from(receiver.received[0].body, 'utf8'))).toBe(sig.slice('sha256='.length));

      const patch = await api.patch(`/api/v1/tasks/${taskId}`).set('Authorization', `Bearer ${owner.token}`).send({ version: 1, status: 'in_progress' });
      expect(patch.status).toBe(200);
      await waitFor(() => receiver.received.length >= 2);
      expect((JSON.parse(receiver.received[1].body) as Record<string, unknown>).type).toBe('task.updated');

      const comment = await api.post(`/api/v1/tasks/${taskId}/comments`).set('Authorization', `Bearer ${owner.token}`).send({ body: 'Hello' });
      expect(comment.status).toBe(201);
      await waitFor(() => receiver.received.length >= 3);
      expect((JSON.parse(receiver.received[2].body) as Record<string, unknown>).type).toBe('comment.added');

      const del = await api.delete(`/api/v1/tasks/${taskId}`).set('Authorization', `Bearer ${owner.token}`);
      expect(del.status).toBe(200);
      await waitFor(() => receiver.received.length >= 4);
      expect((JSON.parse(receiver.received[3].body) as Record<string, unknown>).type).toBe('task.deleted');
    } finally {
      await stop(receiver.server);
    }
  });

  it('a failing endpoint is retried and ends up failed/dead-lettered after 3 attempts', async () => {
    const receiver = await startReceiver(500);
    try {
      const store = new MemoryStore();
      const api = request(createApp(store));
      const owner = await register(api, 'fail-owner@example.test');
      const org = await makeOrg(api, owner.token, 'org-fail');
      const project = await makeProject(api, owner.token, org);

      const created = await api.post(`/api/v1/organizations/${org}/webhooks`).set('Authorization', `Bearer ${owner.token}`)
        .send({ url: receiver.url, events: ['task.created'] });
      expect(created.status).toBe(201);

      const taskRes = await api.post(`/api/v1/projects/${project}/tasks`).set('Authorization', `Bearer ${owner.token}`).send({ title: 'Will fail' });
      expect(taskRes.status).toBe(201);

      // The delivery was attempted more than once (3 attempts, then failed).
      await waitFor(() => receiver.attempts() >= 2);
      await waitFor(async () => {
        const res = await api.get(`/api/v1/organizations/${org}/jobs`).set('Authorization', `Bearer ${owner.token}`);
        return res.body.data.failed.notifications.length === 1;
      });
      expect(receiver.attempts()).toBe(3);
      const jobs = await api.get(`/api/v1/organizations/${org}/jobs`).set('Authorization', `Bearer ${owner.token}`);
      const failed = jobs.body.data.failed.notifications as Array<{ name: string; attemptsMade: number; state: string }>;
      expect(failed[0].name).toBe('webhook-delivery');
      expect(failed[0].attemptsMade).toBe(3);
      expect(failed[0].state).toBe('failed');
    } finally {
      await stop(receiver.server);
    }
  });
});

describe('inbound webhooks', () => {
  const originalSecret = process.env.WEBHOOK_INBOUND_SECRET;
  beforeAll(() => { process.env.WEBHOOK_INBOUND_SECRET = INBOUND_SECRET; });
  afterAll(() => {
    if (originalSecret === undefined) delete process.env.WEBHOOK_INBOUND_SECRET;
    else process.env.WEBHOOK_INBOUND_SECRET = originalSecret;
  });

  function sign(raw: string): string {
    return `sha256=${createHmac('sha256', INBOUND_SECRET).update(raw, 'utf8').digest('hex')}`;
  }
  async function postInbound(api: Api, raw: string, signature?: string) {
    let req = api.post('/api/v1/webhooks/incoming').set('Content-Type', 'application/json');
    if (signature !== undefined) req = req.set('X-WorkSphere-Signature', signature);
    return req.send(raw);
  }

  it('valid signature processes once, a replay is deduped, and bad/missing signatures are 401', async () => {
    const store = new MemoryStore();
    const api = request(createApp(store));
    const owner = await register(api, 'in-owner@example.test');
    const org = await makeOrg(api, owner.token, 'org-in');

    const raw = JSON.stringify({ id: 'evt-in-1', type: 'external.task.created', organizationId: org });
    const first = await postInbound(api, raw, sign(raw));
    expect(first.status).toBe(200);
    expect(first.body.data.deduped).toBe(false);
    expect(await store.hasInboundEvent('evt-in-1')).toBe(true);

    const activity = await api.get(`/api/v1/organizations/${org}/activity`).set('Authorization', `Bearer ${owner.token}`);
    expect(activity.status).toBe(200);
    const webhookEntries = (activity.body.data as Array<Record<string, unknown>>)
      .filter((a) => a.entityType === 'webhook_event' && a.entityId === 'evt-in-1');
    expect(webhookEntries).toHaveLength(1);

    const replay = await postInbound(api, raw, sign(raw));
    expect(replay.status).toBe(200);
    expect(replay.body.data.deduped).toBe(true);
    const activityAfter = await api.get(`/api/v1/organizations/${org}/activity`).set('Authorization', `Bearer ${owner.token}`);
    const webhookEntriesAfter = (activityAfter.body.data as Array<Record<string, unknown>>)
      .filter((a) => a.entityType === 'webhook_event' && a.entityId === 'evt-in-1');
    expect(webhookEntriesAfter).toHaveLength(1);

    const wrongSecret = `sha256=${createHmac('sha256', 'wrong-secret').update(raw, 'utf8').digest('hex')}`;
    const badSig = await postInbound(api, raw, wrongSecret);
    expect(badSig.status).toBe(401);
    const missingSig = await postInbound(api, raw);
    expect(missingSig.status).toBe(401);
    // A tampered body no longer matches its signature.
    const tampered = await postInbound(api, `${raw} `, sign(raw));
    expect(tampered.status).toBe(401);

    const noId = JSON.stringify({ type: 'external.task.created', organizationId: org });
    const missingId = await postInbound(api, noId, sign(noId));
    expect(missingId.status).toBe(400);
  });

  it('an event without a known organisation is still stored and acknowledged', async () => {
    const store = new MemoryStore();
    const api = request(createApp(store));
    const raw = JSON.stringify({ id: 'evt-in-2', type: 'ping' });
    const res = await postInbound(api, raw, sign(raw));
    expect(res.status).toBe(200);
    expect(res.body.data.deduped).toBe(false);
    expect(await store.hasInboundEvent('evt-in-2')).toBe(true);
  });

  it('returns 503 WEBHOOK_NOT_CONFIGURED when WEBHOOK_INBOUND_SECRET is unset', async () => {
    const store = new MemoryStore();
    const api = request(createApp(store));
    const raw = JSON.stringify({ id: 'evt-in-3', type: 'ping' });
    delete process.env.WEBHOOK_INBOUND_SECRET;
    try {
      const res = await postInbound(api, raw, sign(raw));
      expect(res.status).toBe(503);
      expect(res.body.error.code).toBe('WEBHOOK_NOT_CONFIGURED');
    } finally {
      process.env.WEBHOOK_INBOUND_SECRET = INBOUND_SECRET;
    }
  });
});
