import { createHash, randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import { ApiError } from '../errors';
import type { Activity, Comment, Invitation, Membership, Milestone, Org, Project, RefreshToken, Role, Store, Task, User } from './types';

/** Postgres implementation of Store. All queries are parameterised; multi-row writes use transactions. */
export class PostgresStore implements Store {
  constructor(private pool: Pool) {}
  private toUser(r: Record<string, unknown>): User { return { id: r.id as string, email: r.email as string, passwordHash: r.password_hash as string, fullName: r.full_name as string, createdAt: (r.created_at as Date).toISOString() }; }
  private toOrg(r: Record<string, unknown>): Org { return { id: r.id as string, name: r.name as string, slug: r.slug as string, createdAt: (r.created_at as Date).toISOString() }; }
  private toTask(r: Record<string, unknown>): Task {
    return { id: r.id as string, organizationId: r.organization_id as string, projectId: r.project_id as string, parentTaskId: r.parent_task_id as string | null, title: r.title as string, description: r.description as string | undefined, status: r.status as Task['status'], priority: r.priority as string, assigneeId: r.assignee_id as string | null, dueDate: r.due_date ? String(r.due_date) : null, version: r.version as number, createdAt: (r.created_at as Date).toISOString(), updatedAt: (r.updated_at as Date).toISOString() };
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
  async listProjects(organizationId: string): Promise<Project[]> {
    const { rows } = await this.pool.query('SELECT * FROM projects WHERE organization_id=$1 ORDER BY created_at DESC', [organizationId]);
    return rows.map((r) => ({ id: r.id, organizationId: r.organization_id, name: r.name, description: r.description, status: r.status, ownerId: r.owner_id, createdAt: r.created_at.toISOString() }));
  }
  async findProjectById(id: string): Promise<Project | null> {
    const { rows } = await this.pool.query('SELECT * FROM projects WHERE id=$1', [id]);
    if (!rows[0]) return null;
    const r = rows[0]; return { id: r.id, organizationId: r.organization_id, name: r.name, description: r.description, status: r.status, ownerId: r.owner_id, createdAt: r.created_at.toISOString() };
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
  async listTasks(projectId: string, filter?: { status?: string }): Promise<Task[]> {
    const { rows } = filter?.status
      ? await this.pool.query('SELECT * FROM tasks WHERE project_id=$1 AND status=$2 ORDER BY created_at', [projectId, filter.status])
      : await this.pool.query('SELECT * FROM tasks WHERE project_id=$1 ORDER BY created_at', [projectId]);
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
  async createComment(taskId: string, organizationId: string, authorId: string, body: string): Promise<Comment> {
    const { rows } = await this.pool.query('INSERT INTO comments(task_id,organization_id,author_id,body) VALUES($1,$2,$3,$4) RETURNING *', [taskId, organizationId, authorId, body]);
    const r = rows[0]; return { id: r.id, taskId: r.task_id, organizationId: r.organization_id, authorId: r.author_id, body: r.body, createdAt: r.created_at.toISOString() };
  }
  async listComments(taskId: string): Promise<Comment[]> {
    const { rows } = await this.pool.query('SELECT * FROM comments WHERE task_id=$1 ORDER BY created_at', [taskId]);
    return rows.map((r) => ({ id: r.id, taskId: r.task_id, organizationId: r.organization_id, authorId: r.author_id, body: r.body, createdAt: r.created_at.toISOString() }));
  }
  async createActivity(a: Omit<Activity, 'id' | 'createdAt'>): Promise<Activity> {
    const { rows } = await this.pool.query('INSERT INTO activity_events(organization_id,actor_id,entity_type,entity_id,action,changes) VALUES($1,$2,$3,$4,$5,$6) RETURNING *', [a.organizationId, a.actorId ?? null, a.entityType, a.entityId, a.action, JSON.stringify(a.changes ?? null)]);
    const r = rows[0]; return { id: r.id, organizationId: r.organization_id, actorId: r.actor_id, entityType: r.entity_type, entityId: r.entity_id, action: r.action, changes: r.changes, createdAt: r.created_at.toISOString() };
  }
  async listActivity(organizationId: string, limit = 50): Promise<Activity[]> {
    const { rows } = await this.pool.query('SELECT * FROM activity_events WHERE organization_id=$1 ORDER BY created_at DESC LIMIT $2', [organizationId, limit]);
    return rows.map((r) => ({ id: r.id, organizationId: r.organization_id, actorId: r.actor_id, entityType: r.entity_type, entityId: r.entity_id, action: r.action, changes: r.changes, createdAt: r.created_at.toISOString() }));
  }
  async storeRefreshToken(t: RefreshToken): Promise<void> {
    await this.pool.query('INSERT INTO refresh_tokens(user_id,token_hash,expires_at) VALUES($1,$2,to_timestamp($3/1000)) ON CONFLICT (token_hash) DO NOTHING', [t.userId, t.tokenHash, t.expiresAt]);
  }
  async findRefreshToken(tokenHash: string): Promise<RefreshToken | null> {
    const { rows } = await this.pool.query('SELECT * FROM refresh_tokens WHERE token_hash=$1', [tokenHash]);
    if (!rows[0]) return null;
    return { userId: rows[0].user_id, tokenHash, expiresAt: new Date(rows[0].expires_at).getTime(), revoked: Boolean(rows[0].revoked_at) };
  }
  async revokeRefreshToken(tokenHash: string): Promise<void> {
    await this.pool.query('UPDATE refresh_tokens SET revoked_at=now() WHERE token_hash=$1', [tokenHash]);
  }
  async close(): Promise<void> { await this.pool.end(); }
}

export const hashToken = (token: string): string => createHash('sha256').update(token).digest('hex');
export const newRefreshToken = (): string => randomUUID() + randomUUID().replace(/-/g, '');
