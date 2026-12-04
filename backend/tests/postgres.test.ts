/**
 * Postgres integration tests (Assessment 03).
 *
 * These run ONLY when DATABASE_URL is set — in GitHub Actions the
 * `postgres-integration` CI job starts a postgres:16 service container and
 * sets DATABASE_URL to it. Locally (no Docker/Postgres in this VM) the
 * suite is skipped and the in-memory tests in api.test.ts / step2.test.ts
 * are the ones that run.
 *
 * The suite applies migrations 001 + 002 + 003 and seed.sql itself, so it proves
 * the migration files, the seed, and the PostgresStore all work together
 * against a real database — not just against the in-memory store.
 */
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import request from 'supertest';
import { createApp } from '../src/app';
import { PostgresStore } from '../src/db/postgres';
import { refresh, register } from '../src/services/auth';

const DATABASE_URL = process.env.DATABASE_URL || '';
const describePg = DATABASE_URL ? describe : describe.skip;

function sql(filename: string): string {
  return readFileSync(join(__dirname, '..', '..', 'db', 'migrations', filename), 'utf8');
}

describe('postgres integration', () => {
  it('reports whether the Postgres integration suite is enabled', () => {
    expect(typeof DATABASE_URL).toBe('string');
  });

  describePg('against a real postgres:16 database', () => {
    let pool: Pool;
    let store: PostgresStore;

    beforeAll(async () => {
      pool = new Pool({ connectionString: DATABASE_URL, max: 5 });
      await pool.query(sql('001_init.sql'));
      await pool.query(sql('002_step2.sql'));
      await pool.query(sql('003_step5.sql'));
      await pool.query(readFileSync(join(__dirname, '..', '..', 'db', 'seed.sql'), 'utf8'));
      store = new PostgresStore(pool);
    }, 60_000);

    afterAll(async () => {
      await store.close();
    });

    it('migrations + seed: the seeded Acme org and its project exist', async () => {
      const org = await store.findOrgById('11111111-1111-1111-1111-111111111111');
      expect(org?.name).toBe('Acme Corp');
      const projects = await store.listProjects(org!.id);
      expect(projects.map((p) => p.name)).toContain('Website Redesign');
      const tasks = await store.listTasks('33333333-3333-3333-3333-333333333333');
      expect(tasks.length).toBeGreaterThanOrEqual(2);
    });

    it('full Step 2 flow: search/filter/sort, subtasks, attachments, project update/delete', async () => {
      const suffix = randomUUID().slice(0, 8);
      const user = await store.createUser(`pg-${suffix}@example.test`, 'hash', 'PG User');
      const org = await store.createOrg(`PG Org ${suffix}`, `pg-org-${suffix}`, user.id);
      const project = await store.createProject(org.id, 'PG Project', 'postgres test', user.id);
      const t1 = await store.createTask({
        organizationId: org.id, projectId: project.id, parentTaskId: null,
        title: 'Design homepage', description: undefined, status: 'todo', priority: 'high',
        assigneeId: user.id, dueDate: '2026-12-20',
      });
      const t2 = await store.createTask({
        organizationId: org.id, projectId: project.id, parentTaskId: null,
        title: 'Write copy', description: undefined, status: 'todo', priority: 'low',
        assigneeId: null, dueDate: '2026-12-25',
      });
      await store.createTask({
        organizationId: org.id, projectId: project.id, parentTaskId: t1.id,
        title: 'Child task', description: undefined, status: 'todo', priority: 'medium',
        assigneeId: null, dueDate: null,
      });

      const searched = await store.listTasks(project.id, { search: 'design' });
      expect(searched).toHaveLength(1);
      const byPriority = await store.listTasks(project.id, { priority: 'low' });
      expect(byPriority.map((t) => t.title)).toEqual(['Write copy']);
      const sorted = await store.listTasks(project.id, { sortBy: 'due_date', sortOrder: 'asc' });
      expect(sorted.slice(0, 2).map((t) => t.title)).toEqual(['Design homepage', 'Write copy']);
      expect(await store.listSubtasks(t1.id)).toHaveLength(1);

      // Optimistic locking still works against Postgres (atomic UPDATE).
      const updated = await store.updateTaskOptimistic(t1.id, 1, { status: 'in_progress' });
      expect(updated.version).toBe(2);
      await expect(store.updateTaskOptimistic(t1.id, 1, { status: 'done' })).rejects.toMatchObject({ status: 409 });

      const att = await store.createAttachment({
        taskId: t1.id, organizationId: org.id, fileName: 'brief.pdf',
        storageKey: `attachments/${t1.id}/brief.pdf`, contentType: 'application/pdf', sizeBytes: 42, uploadedBy: user.id,
      });
      expect((await store.listAttachments(t1.id)).map((a) => a.id)).toContain(att.id);
      await store.deleteAttachment(att.id);
      expect(await store.listAttachments(t1.id)).toHaveLength(0);

      const renamed = await store.updateProject(project.id, { name: 'PG Project v2' });
      expect(renamed.name).toBe('PG Project v2');
      await store.deleteTask(t2.id);
      expect(await store.findTaskById(t2.id)).toBeNull();

      // Deleting the project cascades to its tasks (ON DELETE CASCADE).
      await store.deleteProject(project.id);
      expect(await store.findTaskById(t1.id)).toBeNull();
    });

    it('refresh-token reuse revokes the whole family in Postgres', async () => {
      const suffix = randomUUID().slice(0, 8);
      const tokens = await register(store, `pg-reuse-${suffix}@example.test`, 'password123', 'PG Reuse');
      const rotated = await refresh(store, tokens.refreshToken);
      await expect(refresh(store, tokens.refreshToken)).rejects.toMatchObject({ status: 401 });
      // The rotated token is dead too — its family was revoked on reuse.
      await expect(refresh(store, rotated.refreshToken)).rejects.toMatchObject({ status: 401 });
    });

    it('Step 5 store methods: email outbox dedup, webhooks, inbound dedup, billing', async () => {
      const suffix = randomUUID().slice(0, 8);
      const user = await store.createUser(`pg-s5-${suffix}@example.test`, 'hash', 'PG Step5');
      const org = await store.createOrg(`PG S5 Org ${suffix}`, `pg-s5-${suffix}`, user.id);

      // Email outbox: same idempotency key stores once.
      const outboxEntry = { idempotencyKey: `key-${suffix}`, to: user.email, subject: 'Hi', text: 'Hello', mode: 'log' as const };
      const first = await store.storeEmailOutbox(outboxEntry);
      const second = await store.storeEmailOutbox(outboxEntry);
      expect(second.id).toBe(first.id);
      expect(await store.listEmailOutbox(10)).toContainEqual(expect.objectContaining({ idempotencyKey: `key-${suffix}` }));

      // Webhooks: create, list, find, delete.
      const hook = await store.createWebhook({ organizationId: org.id, url: 'https://example.test/hook', events: ['task.created'], secret: 'secret' });
      expect((await store.listWebhooks(org.id)).map((w) => w.id)).toContain(hook.id);
      expect((await store.findWebhookById(hook.id))?.url).toBe('https://example.test/hook');
      await store.deleteWebhook(hook.id);
      expect(await store.findWebhookById(hook.id)).toBeNull();

      // Inbound events: storing the same event id twice is a no-op.
      const eventId = `evt-${suffix}`;
      await store.storeInboundEvent({ eventId, type: 'task.created', payload: { hello: 'world' } });
      await store.storeInboundEvent({ eventId, type: 'task.created', payload: { hello: 'world' } });
      expect(await store.hasInboundEvent(eventId)).toBe(true);
      expect(await store.hasInboundEvent(`nope-${suffix}`)).toBe(false);

      // Billing: nothing stored yet, then an upgrade, then Stripe-event dedup.
      expect(await store.getOrgBilling(org.id)).toBeNull();
      const billing = await store.updateOrgBilling(org.id, { plan: 'pro', status: 'active', stripeCustomerId: 'cus_test', stripeSubscriptionId: 'sub_test' });
      expect(billing.plan).toBe('pro');
      expect(billing.status).toBe('active');
      expect((await store.getOrgBilling(org.id))?.stripeCustomerId).toBe('cus_test');
      await store.storeStripeEvent({ eventId: `stripe-${suffix}`, type: 'checkout.session.completed' });
      expect(await store.hasStripeEvent(`stripe-${suffix}`)).toBe(true);
    });

    it('HTTP smoke test: register, create org/project, search tasks', async () => {
      const api = request(createApp(store));
      const suffix = randomUUID().slice(0, 8);
      const reg = await api.post('/api/v1/auth/register').send({ email: `pg-http-${suffix}@example.test`, password: 'password123', fullName: 'PG HTTP' });
      expect(reg.status).toBe(201);
      const token = reg.body.data.accessToken as string;
      const orgRes = await api.post('/api/v1/organizations').set('Authorization', `Bearer ${token}`).send({ name: 'PG HTTP Org', slug: `pg-http-${suffix}` });
      expect(orgRes.status).toBe(201);
      const orgId = orgRes.body.data.id as string;
      const projRes = await api.post(`/api/v1/organizations/${orgId}/projects`).set('Authorization', `Bearer ${token}`).send({ name: 'PG HTTP Project' });
      expect(projRes.status).toBe(201);
      const projectId = projRes.body.data.id as string;
      await api.post(`/api/v1/projects/${projectId}/tasks`).set('Authorization', `Bearer ${token}`).send({ title: 'Searchable task', priority: 'urgent' });
      const found = await api.get(`/api/v1/projects/${projectId}/tasks?search=searchable`).set('Authorization', `Bearer ${token}`);
      expect(found.status).toBe(200);
      expect(found.body.data).toHaveLength(1);
    });
  });
});
