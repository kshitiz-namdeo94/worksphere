import { createHash, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { ApiError } from '../errors';
import type { Activity, ActivityFilter, Attachment, Comment, EmailOutboxEntry, InboundEvent, Invitation, Membership, Milestone, NewEmailOutboxEntry, NewNotification, NewWebhook, Notification, Org, OrgBilling, OrgBillingPatch, Project, ProjectFilter, RefreshToken, Role, Store, Task, TaskFilter, User, Webhook } from './types';

/** Postgres implementation of Store. All queries are parameterised; multi-row writes use transactions. */
export class PostgresStore implements Store {
  readonly kind = 'postgres' as const;
  constructor(private pool: Pool) {}
  private toUser(r: Record<string, unknown>): User { return { id: r.id as string, email: r.email as string, passwordHash: r.password_hash as string, fullName: r.full_name as string, createdAt: (r.created_at as Date).toISOString() }; }
  private toOrg(r: Record<string, unknown>): Org { return { id: r.id as string, name: r.name as string, slug: r.slug as string, createdAt: (r.created_at as Date).toISOString() }; }
  private toTask(r: Record<string, unknown>): Task {
    return { id: r.id as string, organizationId: r.organization_id as string, projectId: r.project_id as string, parentTaskId: r.parent_task_id as string | null, title: r.title as string, description: r.description as string | undefined, status: r.status as Task['status'], priority: r.priority as string, assigneeId: r.assignee_id as string | null, dueDate: r.due_date ? String(r.due_date).slice(0, 10) : null, version: r.version as number, createdAt: (r.created_at as Date).toISOString(), updatedAt: (r.updated_at as Date).toISOString() };
  }
  private toAttachment(r: Record<string, unknown>): Attachment {
    return { id: r.id as string, taskId: r.task_id as string, organizationId: r.organization_id as string, fileName: r.file_name as string, storageKey: r.storage_key as string, contentType: r.content_type as string | null, sizeBytes: r.size_bytes === null || r.size_bytes === undefined ? null : Number(r.size_bytes), uploadedBy: r.uploaded_by as string | null, createdAt: (r.created_at as Date).toISOString() };
  }
  private toProject(r: Record<string, unknown>): Project {
    return { id: r.id as string, organizationId: r.organization_id as string, name: r.name as string, description: r.description as string | undefined, status: r.status as string, ownerId: r.owner_id as string, createdAt: (r.created_at as Date).toISOString() };
  }
  async createUser(email: string, passwordHash: string, fullName: string): Promise<User> {
    try {
      const { rows } = await this.pool.query('INSERT INTO users(email,password_hash,full_name) VALUES($1,$2,$3) RETURNING *', [email, passwordHash, fullName]);
      return this.toUser(rows[0]);
    } catch (e: unknown) { if ((e as { code?: string }).code === '23505') throw new ApiError(409, 'EMAIL_TAKEN', 'Email is already registered'); throw e; }
  }
  async findUserByEmail(email: string): Promise<User | null> {
    const { rows } = await this.pool.query('SELECT * FROM users WHERE email=$1', [email]);
    return rows[0] ? this.toUser(rows[0]) : null;
  }
  async findUserById(id: string): Promise<User | null> {
    const { rows } = await this.pool.query('SELECT * FROM users WHERE id=$1', [id]);
    return rows[0] ? this.toUser(rows[0]) : null;
  }
  async createOrg(name: string, slug: string, ownerId: string): Promise<Org> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const { rows } = await client.query('INSERT INTO organizations(name,slug) VALUES($1,$2) RETURNING *', [name, slug]);
      await client.query('INSERT INTO memberships(organization_id,user_id,role) VALUES($1,$2,$3)', [rows[0].id, ownerId, 'org_owner']);
      await client.query('COMMIT');
      return this.toOrg(rows[0]);
    } catch (e) { await client.query('ROLLBACK'); if ((e as { code?: string }).code === '23505') throw new ApiError(409, 'SLUG_TAKEN', 'Organisation slug is already taken'); throw e; }
    finally { client.release(); }
  }
  async findOrgById(id: string): Promise<Org | null> {
    const { rows } = await this.pool.query('SELECT * FROM organizations WHERE id=$1', [id]);
    return rows[0] ? this.toOrg(rows[0]) : null;
  }
  async listOrgsForUser(userId: string): Promise<Array<{ org: Org; role: Role }>> {
    const { rows } = await this.pool.query('SELECT o.*, m.role FROM organizations o JOIN memberships m ON m.organization_id=o.id WHERE m.user_id=$1', [userId]);
    return rows.map((r) => ({ org: this.toOrg(r), role: r.role as Role }));
  }
  async addMembership(organizationId: string, userId: string, role: Role): Promise<Membership> {
    const { rows } = await this.pool.query('INSERT INTO memberships(organization_id,user_id,role) VALUES($1,$2,$3) ON CONFLICT (organization_id,user_id) DO NOTHING RETURNING *', [organizationId, userId, role]);
    if (rows[0]) return { id: rows[0].id, organizationId, userId, role };
    const m = await this.getMembership(organizationId, userId);
    return m!;
  }
  async getMembership(organizationId: string, userId: string): Promise<Membership | null> {
    const { rows } = await this.pool.query('SELECT * FROM memberships WHERE organization_id=$1 AND user_id=$2', [organizationId, userId]);
    return rows[0] ? { id: rows[0].id, organizationId, userId, role: rows[0].role } : null;
  }
  async createInvitation(inv: Omit<Invitation, 'id' | 'status'>): Promise<Invitation> {
    const { rows } = await this.pool.query("INSERT INTO invitations(organization_id,email,role,token_hash,expires_at,invited_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING *", [inv.organizationId, inv.email, inv.role, inv.tokenHash, inv.expiresAt, inv.invitedBy]);
    const r = rows[0]; return { id: r.id, organizationId: r.organization_id, email: r.email, role: r.role, tokenHash: r.token_hash, status: r.status, expiresAt: r.expires_at, invitedBy: r.invited_by };
  }
  async listInvitations(organizationId: string): Promise<Invitation[]> {
    const { rows } = await this.pool.query('SELECT * FROM invitations WHERE organization_id=$1 ORDER BY created_at DESC', [organizationId]);
    return rows.map((r) => ({ id: r.id, organizationId: r.organization_id, email: r.email, role: r.role, tokenHash: r.token_hash, status: r.status, expiresAt: String(r.expires_at), invitedBy: r.invited_by }));
  }
  async createProject(organizationId: string, name: string, description: string | undefined, ownerId: string): Promise<Project> {
    const { rows } = await this.pool.query('INSERT INTO projects(organization_id,name,description,owner_id) VALUES($1,$2,$3,$4) RETURNING *', [organizationId, name, description ?? null, ownerId]);
    const r = rows[0]; return { id: r.id, organizationId: r.organization_id, name: r.name, description: r.description, status: r.status, ownerId: r.owner_id, createdAt: r.created_at.toISOString() };
  }
  async listProjects(organizationId: string, filter?: ProjectFilter): Promise<Project[]> {
    const params: unknown[] = [organizationId];
    let sql = 'SELECT * FROM projects WHERE organization_id=$1';
    if (filter?.search) { params.push(`%${filter.search}%`); sql += ` AND (name ILIKE $${params.length} OR COALESCE(description, '') ILIKE $${params.length})`; }
    if (filter?.status) { params.push(filter.status); sql += ` AND status=$${params.length}`; }
    const sortBy = filter?.sortBy === 'name' ? 'name' : 'created_at';
    const sortOrder = filter?.sortOrder === 'asc' ? 'ASC' : 'DESC';
    sql += ` ORDER BY ${sortBy} ${sortOrder}`;
    const { rows } = await this.pool.query(sql, params);
    return rows.map((r) => this.toProject(r));
  }
  async findProjectById(id: string): Promise<Project | null> {
    const { rows } = await this.pool.query('SELECT * FROM projects WHERE id=$1', [id]);
    return rows[0] ? this.toProject(rows[0]) : null;
  }
  async updateProject(id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'status'>>): Promise<Project> {
    const { rows } = await this.pool.query(
      'UPDATE projects SET name=COALESCE($2,name), description=COALESCE($3,description), status=COALESCE($4,status), updated_at=now() WHERE id=$1 RETURNING *',
      [id, patch.name ?? null, patch.description ?? null, patch.status ?? null],
    );
    if (!rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Project not found');
    return this.toProject(rows[0]);
  }
  async deleteProject(id: string): Promise<void> {
    // ON DELETE CASCADE removes tasks, comments, attachments and milestones.
    const { rowCount } = await this.pool.query('DELETE FROM projects WHERE id=$1', [id]);
    if (!rowCount) throw new ApiError(404, 'NOT_FOUND', 'Project not found');
  }
  async createMilestone(organizationId: string, projectId: string, title: string, dueDate?: string): Promise<Milestone> {
    const { rows } = await this.pool.query('INSERT INTO milestones(project_id,organization_id,title,due_date) VALUES($1,$2,$3,$4) RETURNING *', [projectId, organizationId, title, dueDate ?? null]);
    const r = rows[0]; return { id: r.id, projectId: r.project_id, organizationId: r.organization_id, title: r.title, dueDate: r.due_date ? String(r.due_date) : undefined, status: r.status };
  }
  async listMilestones(projectId: string): Promise<Milestone[]> {
    const { rows } = await this.pool.query('SELECT * FROM milestones WHERE project_id=$1 ORDER BY due_date NULLS LAST', [projectId]);
    return rows.map((r) => ({ id: r.id, projectId: r.project_id, organizationId: r.organization_id, title: r.title, dueDate: r.due_date ? String(r.due_date) : undefined, status: r.status }));
  }
  async createTask(t: Omit<Task, 'id' | 'version' | 'createdAt' | 'updatedAt'>): Promise<Task> {
    const { rows } = await this.pool.query('INSERT INTO tasks(organization_id,project_id,parent_task_id,title,description,status,priority,assignee_id,due_date) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *', [t.organizationId, t.projectId, t.parentTaskId ?? null, t.title, t.description ?? null, t.status, t.priority, t.assigneeId ?? null, t.dueDate ?? null]);
    return this.toTask(rows[0]);
  }
  async listTasks(projectId: string, filter?: TaskFilter): Promise<Task[]> {
    const params: unknown[] = [projectId];
    let sql = 'SELECT * FROM tasks WHERE project_id=$1';
    const add = (clause: string, value: unknown) => { params.push(value); sql += ` AND ${clause.replace('$?', `$${params.length}`)}`; };
    if (filter?.status) add('status=$?', filter.status);
    if (filter?.search) add('title ILIKE $?', `%${filter.search}%`);
    if (filter?.assigneeId) add('assignee_id=$?', filter.assigneeId);
    if (filter?.priority) add('priority=$?', filter.priority);
    if (filter?.dueDate) add('due_date=$?', filter.dueDate);
    if (filter?.dueBefore) add('due_date < $?', filter.dueBefore);
    if (filter?.dueAfter) add('due_date > $?', filter.dueAfter);
    if (filter?.parentTaskId) add('parent_task_id=$?', filter.parentTaskId);
    const sortBy = filter?.sortBy === 'due_date' ? 'due_date' : 'created_at';
    const sortOrder = filter?.sortOrder === 'desc' ? 'DESC' : 'ASC';
    sql += sortBy === 'due_date' ? ` ORDER BY due_date ${sortOrder} NULLS LAST, created_at ASC` : ` ORDER BY created_at ${sortOrder}`;
    const { rows } = await this.pool.query(sql, params);
    return rows.map((r) => this.toTask(r));
  }
  async listSubtasks(parentTaskId: string): Promise<Task[]> {
    const { rows } = await this.pool.query('SELECT * FROM tasks WHERE parent_task_id=$1 ORDER BY created_at', [parentTaskId]);
    return rows.map((r) => this.toTask(r));
  }
  async findTaskById(id: string): Promise<Task | null> {
    const { rows } = await this.pool.query('SELECT * FROM tasks WHERE id=$1', [id]);
    return rows[0] ? this.toTask(rows[0]) : null;
  }
  async updateTaskOptimistic(id: string, expectedVersion: number, patch: Partial<Task>): Promise<Task> {
    // Single atomic UPDATE: version check + increment happen in one statement — no race.
    const { rows } = await this.pool.query(
      'UPDATE tasks SET title=COALESCE($2,title), description=COALESCE($3,description), status=COALESCE($4,status), priority=COALESCE($5,priority), assignee_id=COALESCE($6,assignee_id), due_date=COALESCE($7,due_date), version=version+1, updated_at=now() WHERE id=$1 AND version=$8 RETURNING *',
      [id, patch.title ?? null, patch.description ?? null, patch.status ?? null, patch.priority ?? null, patch.assigneeId ?? null, patch.dueDate ?? null, expectedVersion],
    );
    if (rows[0]) return this.toTask(rows[0]);
    const existing = await this.findTaskById(id);
    if (!existing) throw new ApiError(404, 'NOT_FOUND', 'Task not found');
    throw new ApiError(409, 'STALE_TASK_VERSION', `Task was updated by someone else (expected version ${expectedVersion}, current ${existing.version}). Reload and retry.`);
  }
  async deleteTask(id: string): Promise<void> {
    // ON DELETE CASCADE removes subtasks, comments and attachments.
    const { rowCount } = await this.pool.query('DELETE FROM tasks WHERE id=$1', [id]);
    if (!rowCount) throw new ApiError(404, 'NOT_FOUND', 'Task not found');
  }
  async createComment(taskId: string, organizationId: string, authorId: string, body: string): Promise<Comment> {
    const { rows } = await this.pool.query('INSERT INTO comments(task_id,organization_id,author_id,body) VALUES($1,$2,$3,$4) RETURNING *', [taskId, organizationId, authorId, body]);
    const r = rows[0]; return { id: r.id, taskId: r.task_id, organizationId: r.organization_id, authorId: r.author_id, body: r.body, createdAt: r.created_at.toISOString() };
  }
  async listComments(taskId: string): Promise<Comment[]> {
    const { rows } = await this.pool.query('SELECT * FROM comments WHERE task_id=$1 ORDER BY created_at', [taskId]);
    return rows.map((r) => ({ id: r.id, taskId: r.task_id, organizationId: r.organization_id, authorId: r.author_id, body: r.body, createdAt: r.created_at.toISOString() }));
  }
  async createAttachment(a: Omit<Attachment, 'id' | 'createdAt'>): Promise<Attachment> {
    const { rows } = await this.pool.query(
      'INSERT INTO attachments(task_id,organization_id,file_name,storage_key,content_type,size_bytes,uploaded_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',
      [a.taskId, a.organizationId, a.fileName, a.storageKey, a.contentType ?? null, a.sizeBytes ?? null, a.uploadedBy ?? null],
    );
    return this.toAttachment(rows[0]);
  }
  async listAttachments(taskId: string): Promise<Attachment[]> {
    const { rows } = await this.pool.query('SELECT * FROM attachments WHERE task_id=$1 ORDER BY created_at', [taskId]);
    return rows.map((r) => this.toAttachment(r));
  }
  async findAttachmentById(id: string): Promise<Attachment | null> {
    const { rows } = await this.pool.query('SELECT * FROM attachments WHERE id=$1', [id]);
    return rows[0] ? this.toAttachment(rows[0]) : null;
  }
  async updateAttachment(id: string, patch: Partial<Pick<Attachment, 'storageKey' | 'sizeBytes' | 'contentType'>>): Promise<Attachment> {
    const { rows } = await this.pool.query(
      'UPDATE attachments SET storage_key=COALESCE($2,storage_key), content_type=COALESCE($3,content_type), size_bytes=COALESCE($4,size_bytes) WHERE id=$1 RETURNING *',
      [id, patch.storageKey ?? null, patch.contentType ?? null, patch.sizeBytes ?? null],
    );
    if (!rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Attachment not found');
    return this.toAttachment(rows[0]);
  }
  async deleteAttachment(id: string): Promise<void> {
    const { rowCount } = await this.pool.query('DELETE FROM attachments WHERE id=$1', [id]);
    if (!rowCount) throw new ApiError(404, 'NOT_FOUND', 'Attachment not found');
  }
  private toEmailOutbox(r: Record<string, unknown>): EmailOutboxEntry {
    return {
      id: r.id as string, idempotencyKey: r.idempotency_key as string, to: r.to_email as string,
      subject: r.subject as string, text: r.body_text as string, mode: r.mode as 'smtp' | 'log',
      messageId: r.message_id as string | null,
      createdAt: (r.created_at as Date).toISOString(),
    };
  }
  async storeEmailOutbox(entry: NewEmailOutboxEntry): Promise<EmailOutboxEntry> {
    // UNIQUE(idempotency_key) + ON CONFLICT DO NOTHING: a retried job never stores twice.
    const { rows } = await this.pool.query(
      'INSERT INTO email_outbox(idempotency_key,to_email,subject,body_text,mode,message_id) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT (idempotency_key) DO NOTHING RETURNING *',
      [entry.idempotencyKey, entry.to, entry.subject, entry.text, entry.mode, entry.messageId ?? null],
    );
    if (rows[0]) return this.toEmailOutbox(rows[0]);
    const existing = await this.pool.query('SELECT * FROM email_outbox WHERE idempotency_key=$1', [entry.idempotencyKey]);
    return this.toEmailOutbox(existing.rows[0]);
  }
  async listEmailOutbox(limit = 50): Promise<EmailOutboxEntry[]> {
    const { rows } = await this.pool.query('SELECT * FROM email_outbox ORDER BY created_at DESC LIMIT $1', [limit]);
    return rows.map((r) => this.toEmailOutbox(r));
  }
  async createActivity(a: Omit<Activity, 'id' | 'createdAt'>): Promise<Activity> {
    const { rows } = await this.pool.query('INSERT INTO activity_events(organization_id,actor_id,entity_type,entity_id,action,changes) VALUES($1,$2,$3,$4,$5,$6) RETURNING *', [a.organizationId, a.actorId ?? null, a.entityType, a.entityId, a.action, JSON.stringify(a.changes ?? null)]);
    const r = rows[0]; return { id: r.id, organizationId: r.organization_id, actorId: r.actor_id, entityType: r.entity_type, entityId: r.entity_id, action: r.action, changes: r.changes, createdAt: r.created_at.toISOString() };
  }
  async listActivity(organizationId: string, limit = 50, filter?: ActivityFilter): Promise<Activity[]> {
    const params: unknown[] = [organizationId];
    let sql = 'SELECT * FROM activity_events WHERE organization_id=$1';
    const add = (clause: string, value: unknown) => { params.push(value); sql += ` AND ${clause.replace('$?', `$${params.length}`)}`; };
    if (filter?.actorId) add('actor_id=$?', filter.actorId);
    if (filter?.entityType) add('entity_type=$?', filter.entityType);
    if (filter?.entityId) add('entity_id=$?', filter.entityId);
    params.push(limit);
    sql += ` ORDER BY created_at DESC LIMIT $${params.length}`;
    const { rows } = await this.pool.query(sql, params);
    return rows.map((r) => ({ id: r.id, organizationId: r.organization_id, actorId: r.actor_id, entityType: r.entity_type, entityId: r.entity_id, action: r.action, changes: r.changes, createdAt: r.created_at.toISOString() }));
  }
  private toNotification(r: Record<string, unknown>): Notification {
    const p = (r.payload ?? {}) as Record<string, unknown>;
    return {
      id: r.id as string, organizationId: r.organization_id as string, userId: r.user_id as string,
      type: r.type as string, title: (p.title as string) ?? '', body: p.body as string | undefined,
      entityType: p.entityType as string | undefined, entityId: p.entityId as string | undefined,
      idempotencyKey: p.idempotencyKey as string | undefined,
      readAt: r.read_at ? (r.read_at as Date).toISOString() : null,
      createdAt: (r.created_at as Date).toISOString(),
    };
  }
  async storeNotification(n: NewNotification): Promise<Notification> {
    // No unique constraint exists on payload->>'idempotencyKey', so check
    // first and return the existing row instead of creating a duplicate.
    if (n.idempotencyKey) {
      const { rows } = await this.pool.query(
        "SELECT * FROM notifications WHERE user_id=$1 AND payload->>'idempotencyKey'=$2 LIMIT 1",
        [n.userId, n.idempotencyKey],
      );
      if (rows[0]) return this.toNotification(rows[0]);
    }
    const payload = {
      title: n.title, body: n.body ?? null, entityType: n.entityType ?? null,
      entityId: n.entityId ?? null, idempotencyKey: n.idempotencyKey ?? null, event: n.event ?? null,
    };
    const { rows } = await this.pool.query(
      'INSERT INTO notifications(organization_id,user_id,type,payload) VALUES($1,$2,$3,$4) RETURNING *',
      [n.organizationId, n.userId, n.type, JSON.stringify(payload)],
    );
    return this.toNotification(rows[0]);
  }
  async listNotificationsForUser(userId: string, limit = 50): Promise<Notification[]> {
    const { rows } = await this.pool.query(
      'SELECT * FROM notifications WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2', [userId, limit],
    );
    return rows.map((r) => this.toNotification(r));
  }
  async storeRefreshToken(t: RefreshToken): Promise<void> {
    // expiresAt is a JS millisecond epoch. Pass it as an ISO timestamp
    // instead of to_timestamp($4/1000): in Postgres $4/1000 can be
    // inferred as integer division, and the millisecond value overflows
    // a 32-bit integer, so the INSERT failed in CI (register -> 500).
    await this.pool.query('INSERT INTO refresh_tokens(user_id,token_hash,family_id,expires_at) VALUES($1,$2,$3,$4) ON CONFLICT (token_hash) DO NOTHING', [t.userId, t.tokenHash, t.familyId, new Date(t.expiresAt).toISOString()]);
  }
  async findRefreshToken(tokenHash: string): Promise<RefreshToken | null> {
    const { rows } = await this.pool.query('SELECT * FROM refresh_tokens WHERE token_hash=$1', [tokenHash]);
    if (!rows[0]) return null;
    return { userId: rows[0].user_id, tokenHash, familyId: rows[0].family_id ?? '', expiresAt: new Date(rows[0].expires_at).getTime(), revoked: Boolean(rows[0].revoked_at) };
  }
  async revokeRefreshToken(tokenHash: string): Promise<void> {
    await this.pool.query('UPDATE refresh_tokens SET revoked_at=now() WHERE token_hash=$1', [tokenHash]);
  }
  async revokeRefreshTokenFamily(familyId: string): Promise<void> {
    await this.pool.query('UPDATE refresh_tokens SET revoked_at=now() WHERE family_id=$1', [familyId]);
  }
  private toWebhook(r: Record<string, unknown>): Webhook {
    const events = r.events;
    return {
      id: r.id as string, organizationId: r.organization_id as string, url: r.url as string,
      events: Array.isArray(events) ? (events as string[]) : typeof events === 'string' ? (JSON.parse(events) as string[]) : [],
      secret: r.secret as string, createdAt: (r.created_at as Date).toISOString(),
    };
  }
  async createWebhook(w: NewWebhook): Promise<Webhook> {
    const { rows } = await this.pool.query(
      'INSERT INTO webhooks(organization_id,url,events,secret) VALUES($1,$2,$3,$4) RETURNING *',
      [w.organizationId, w.url, JSON.stringify(w.events), w.secret],
    );
    return this.toWebhook(rows[0]);
  }
  async listWebhooks(organizationId: string): Promise<Webhook[]> {
    const { rows } = await this.pool.query('SELECT * FROM webhooks WHERE organization_id=$1 ORDER BY created_at', [organizationId]);
    return rows.map((r) => this.toWebhook(r));
  }
  async findWebhookById(id: string): Promise<Webhook | null> {
    const { rows } = await this.pool.query('SELECT * FROM webhooks WHERE id=$1', [id]);
    return rows[0] ? this.toWebhook(rows[0]) : null;
  }
  async deleteWebhook(id: string): Promise<void> {
    const { rowCount } = await this.pool.query('DELETE FROM webhooks WHERE id=$1', [id]);
    if (!rowCount) throw new ApiError(404, 'NOT_FOUND', 'Webhook not found');
  }
  async storeInboundEvent(e: { eventId: string; type: string; payload: unknown }): Promise<InboundEvent> {
    const { rows } = await this.pool.query(
      'INSERT INTO inbound_events(event_id,type,payload) VALUES($1,$2,$3) ON CONFLICT (event_id) DO NOTHING RETURNING *',
      [e.eventId, e.type, JSON.stringify(e.payload)],
    );
    if (rows[0]) {
      return { eventId: rows[0].event_id as string, type: rows[0].type as string, payload: rows[0].payload, receivedAt: (rows[0].received_at as Date).toISOString() };
    }
    const existing = await this.pool.query('SELECT * FROM inbound_events WHERE event_id=$1', [e.eventId]);
    const r = existing.rows[0];
    return { eventId: r.event_id as string, type: r.type as string, payload: r.payload, receivedAt: (r.received_at as Date).toISOString() };
  }
  async hasInboundEvent(eventId: string): Promise<boolean> {
    const { rows } = await this.pool.query('SELECT 1 FROM inbound_events WHERE event_id=$1', [eventId]);
    return rows.length > 0;
  }
  async getOrgBilling(organizationId: string): Promise<OrgBilling | null> {
    const { rows } = await this.pool.query(
      'SELECT plan, subscription_status, stripe_customer_id, stripe_subscription_id FROM organizations WHERE id=$1',
      [organizationId],
    );
    if (!rows[0]) return null;
    const r = rows[0];
    return {
      plan: (r.plan as string) ?? 'free',
      status: (r.subscription_status as string) ?? 'none',
      stripeCustomerId: (r.stripe_customer_id as string) ?? undefined,
      stripeSubscriptionId: (r.stripe_subscription_id as string) ?? undefined,
    };
  }
  async updateOrgBilling(organizationId: string, patch: OrgBillingPatch): Promise<OrgBilling> {
    const { rows } = await this.pool.query(
      `UPDATE organizations SET
         plan = COALESCE($2, plan),
         subscription_status = COALESCE($3, subscription_status),
         stripe_customer_id = COALESCE($4, stripe_customer_id),
         stripe_subscription_id = COALESCE($5, stripe_subscription_id)
       WHERE id=$1
       RETURNING plan, subscription_status, stripe_customer_id, stripe_subscription_id`,
      [organizationId, patch.plan ?? null, patch.status ?? null, patch.stripeCustomerId ?? null, patch.stripeSubscriptionId ?? null],
    );
    if (!rows[0]) throw new ApiError(404, 'NOT_FOUND', 'Organisation not found');
    const r = rows[0];
    return {
      plan: (r.plan as string) ?? 'free',
      status: (r.subscription_status as string) ?? 'none',
      stripeCustomerId: (r.stripe_customer_id as string) ?? undefined,
      stripeSubscriptionId: (r.stripe_subscription_id as string) ?? undefined,
    };
  }
  async storeStripeEvent(event: { eventId: string; type: string }): Promise<void> {
    await this.pool.query(
      'INSERT INTO stripe_events(event_id, type) VALUES($1, $2) ON CONFLICT (event_id) DO NOTHING',
      [event.eventId, event.type],
    );
  }
  async hasStripeEvent(eventId: string): Promise<boolean> {
    const { rows } = await this.pool.query('SELECT 1 FROM stripe_events WHERE event_id=$1', [eventId]);
    return rows.length > 0;
  }
  async close(): Promise<void> { await this.pool.end(); }
}

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
export const newRefreshToken = (): string => randomUUID() + randomUUID().replace(/-/g, '');
