import { randomUUID } from 'node:crypto';
import { ApiError } from '../errors';
import type { Activity, ActivityFilter, Attachment, Comment, EmailOutboxEntry, InboundEvent, Invitation, Membership, Milestone, NewEmailOutboxEntry, NewNotification, NewWebhook, Notification, Org, OrgBilling, OrgBillingPatch, Project, ProjectFilter, RefreshToken, Role, Store, Task, TaskFilter, User, Webhook } from './types';
import { sortProjects, sortTasks } from './types';

/**
 * In-memory store — used ONLY when DATABASE_URL is unset.
 * Same Store interface as PostgresStore, so services/routes behave identically.
 * Data is lost on restart and is not shared between processes. Do not use in production.
 */
export class MemoryStore implements Store {
  readonly kind = 'memory' as const;
  private users = new Map<string, User>();
  private orgs = new Map<string, Org>();
  private memberships = new Map<string, Membership>();
  private invitations = new Map<string, Invitation>();
  private projects = new Map<string, Project>();
  private milestones = new Map<string, Milestone>();
  private tasks = new Map<string, Task>();
  private comments = new Map<string, Comment>();
  private attachments = new Map<string, Attachment>();
  private activities: Activity[] = [];
  private notifications: Notification[] = [];
  private emailOutbox: EmailOutboxEntry[] = [];
  private refreshTokens = new Map<string, RefreshToken>();
  private webhooks = new Map<string, Webhook>();
  private inboundEvents = new Map<string, InboundEvent>();
  private orgBilling = new Map<string, OrgBilling>();
  private stripeEvents = new Set<string>();
  private now(): string { return new Date().toISOString(); }

  async createUser(email: string, passwordHash: string, fullName: string): Promise<User> {
    if ([...this.users.values()].some((u) => u.email === email)) throw new ApiError(409, 'EMAIL_TAKEN', 'Email is already registered');
    const user: User = { id: randomUUID(), email, passwordHash, fullName, createdAt: this.now() };
    this.users.set(user.id, user);
    return user;
  }
  async findUserByEmail(email: string): Promise<User | null> {
    return [...this.users.values()].find((u) => u.email === email) ?? null;
  }
  async findUserById(id: string): Promise<User | null> { return this.users.get(id) ?? null; }

  async createOrg(name: string, slug: string, ownerId: string): Promise<Org> {
    if ([...this.orgs.values()].some((o) => o.slug === slug)) throw new ApiError(409, 'SLUG_TAKEN', 'Organisation slug is already taken');
    const org: Org = { id: randomUUID(), name, slug, createdAt: this.now() };
    this.orgs.set(org.id, org);
    await this.addMembership(org.id, ownerId, 'org_owner');
    return org;
  }
  async findOrgById(id: string): Promise<Org | null> { return this.orgs.get(id) ?? null; }
  async listOrgsForUser(userId: string): Promise<Array<{ org: Org; role: Role }>> {
    return [...this.memberships.values()].filter((m) => m.userId === userId)
      .map((m) => ({ org: this.orgs.get(m.organizationId)!, role: m.role })).filter((x) => x.org);
  }
  async addMembership(organizationId: string, userId: string, role: Role): Promise<Membership> {
    const existing = await this.getMembership(organizationId, userId);
    if (existing) return existing;
    const m: Membership = { id: randomUUID(), organizationId, userId, role };
    this.memberships.set(m.id, m);
    return m;
  }
  async getMembership(organizationId: string, userId: string): Promise<Membership | null> {
    return [...this.memberships.values()].find((m) => m.organizationId === organizationId && m.userId === userId) ?? null;
  }
  async createInvitation(inv: Omit<Invitation, 'id' | 'status'>): Promise<Invitation> {
    const row: Invitation = { ...inv, id: randomUUID(), status: 'pending' };
    this.invitations.set(row.id, row);
    return row;
  }
  async listInvitations(organizationId: string): Promise<Invitation[]> {
    return [...this.invitations.values()].filter((i) => i.organizationId === organizationId);
  }
  async createProject(organizationId: string, name: string, description: string | undefined, ownerId: string): Promise<Project> {
    const p: Project = { id: randomUUID(), organizationId, name, description, status: 'active', ownerId, createdAt: this.now() };
    this.projects.set(p.id, p);
    return p;
  }
  async listProjects(organizationId: string, filter?: ProjectFilter): Promise<Project[]> {
    let rows = [...this.projects.values()].filter((p) => p.organizationId === organizationId);
    if (filter?.search) {
      const q = filter.search.toLowerCase();
      rows = rows.filter((p) => p.name.toLowerCase().includes(q) || (p.description ?? '').toLowerCase().includes(q));
    }
    if (filter?.status) rows = rows.filter((p) => p.status === filter.status);
    return sortProjects(rows, filter?.sortBy ?? 'created_at', filter?.sortOrder ?? 'desc');
  }
  async findProjectById(id: string): Promise<Project | null> { return this.projects.get(id) ?? null; }
  async updateProject(id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'status'>>): Promise<Project> {
    const current = this.projects.get(id);
    if (!current) throw new ApiError(404, 'NOT_FOUND', 'Project not found');
    const updated: Project = { ...current, ...patch };
    this.projects.set(id, updated);
    return updated;
  }
  async deleteProject(id: string): Promise<void> {
    const project = this.projects.get(id);
    if (!project) throw new ApiError(404, 'NOT_FOUND', 'Project not found');
    // Cascade in-memory (Postgres does this with ON DELETE CASCADE): tasks,
    // their subtasks, comments and attachments, then milestones.
    const taskIds = [...this.tasks.values()].filter((t) => t.projectId === id).map((t) => t.id);
    for (const taskId of taskIds) await this.deleteTask(taskId);
    for (const m of [...this.milestones.values()]) if (m.projectId === id) this.milestones.delete(m.id);
    this.projects.delete(id);
  }
  async createMilestone(organizationId: string, projectId: string, title: string, dueDate?: string): Promise<Milestone> {
    const m: Milestone = { id: randomUUID(), projectId, organizationId, title, dueDate, status: 'open' };
    this.milestones.set(m.id, m);
    return m;
  }
  async listMilestones(projectId: string): Promise<Milestone[]> {
    return [...this.milestones.values()].filter((m) => m.projectId === projectId);
  }
  async createTask(t: Omit<Task, 'id' | 'version' | 'createdAt' | 'updatedAt'>): Promise<Task> {
    const row: Task = { ...t, id: randomUUID(), version: 1, createdAt: this.now(), updatedAt: this.now() };
    this.tasks.set(row.id, row);
    return row;
  }
  async listTasks(projectId: string, filter?: TaskFilter): Promise<Task[]> {
    let rows = [...this.tasks.values()].filter((t) => t.projectId === projectId);
    if (filter?.status) rows = rows.filter((t) => t.status === filter.status);
    if (filter?.search) {
      const q = filter.search.toLowerCase();
      rows = rows.filter((t) => t.title.toLowerCase().includes(q));
    }
    if (filter?.assigneeId) rows = rows.filter((t) => t.assigneeId === filter.assigneeId);
    if (filter?.priority) rows = rows.filter((t) => t.priority === filter.priority);
    if (filter?.dueDate) rows = rows.filter((t) => t.dueDate === filter.dueDate);
    if (filter?.dueBefore) rows = rows.filter((t) => t.dueDate !== null && t.dueDate !== undefined && t.dueDate < filter.dueBefore!);
    if (filter?.dueAfter) rows = rows.filter((t) => t.dueDate !== null && t.dueDate !== undefined && t.dueDate > filter.dueAfter!);
    if (filter?.parentTaskId) rows = rows.filter((t) => t.parentTaskId === filter.parentTaskId);
    return sortTasks(rows, filter?.sortBy ?? 'created_at', filter?.sortOrder ?? 'asc');
  }
  async listSubtasks(parentTaskId: string): Promise<Task[]> {
    return [...this.tasks.values()]
      .filter((t) => t.parentTaskId === parentTaskId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async findTaskById(id: string): Promise<Task | null> { return this.tasks.get(id) ?? null; }
  async updateTaskOptimistic(id: string, expectedVersion: number, patch: Partial<Task>): Promise<Task> {
    const current = this.tasks.get(id);
    if (!current) throw new ApiError(404, 'NOT_FOUND', 'Task not found');
    if (current.version !== expectedVersion) {
      throw new ApiError(409, 'STALE_TASK_VERSION', `Task was updated by someone else (expected version ${expectedVersion}, current ${current.version}). Reload and retry.`);
    }
    const updated: Task = { ...current, ...patch, version: current.version + 1, updatedAt: this.now() };
    this.tasks.set(id, updated);
    return updated;
  }
  async deleteTask(id: string): Promise<void> {
    const task = this.tasks.get(id);
    if (!task) throw new ApiError(404, 'NOT_FOUND', 'Task not found');
    // Subtasks first (their parent is being removed), then comments/attachments.
    for (const sub of [...this.tasks.values()]) if (sub.parentTaskId === id) await this.deleteTask(sub.id);
    for (const c of [...this.comments.values()]) if (c.taskId === id) this.comments.delete(c.id);
    for (const a of [...this.attachments.values()]) if (a.taskId === id) this.attachments.delete(a.id);
    this.tasks.delete(id);
  }
  async createComment(taskId: string, organizationId: string, authorId: string, body: string): Promise<Comment> {
    const c: Comment = { id: randomUUID(), taskId, organizationId, authorId, body, createdAt: this.now() };
    this.comments.set(c.id, c);
    return c;
  }
  async listComments(taskId: string): Promise<Comment[]> {
    return [...this.comments.values()].filter((c) => c.taskId === taskId);
  }
  async createAttachment(a: Omit<Attachment, 'id' | 'createdAt'>): Promise<Attachment> {
    const row: Attachment = { ...a, id: randomUUID(), createdAt: this.now() };
    this.attachments.set(row.id, row);
    return row;
  }
  async listAttachments(taskId: string): Promise<Attachment[]> {
    return [...this.attachments.values()]
      .filter((a) => a.taskId === taskId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async findAttachmentById(id: string): Promise<Attachment | null> { return this.attachments.get(id) ?? null; }
  async updateAttachment(id: string, patch: Partial<Pick<Attachment, 'storageKey' | 'sizeBytes' | 'contentType'>>): Promise<Attachment> {
    const current = this.attachments.get(id);
    if (!current) throw new ApiError(404, 'NOT_FOUND', 'Attachment not found');
    const updated: Attachment = { ...current, ...patch };
    this.attachments.set(id, updated);
    return updated;
  }
  async deleteAttachment(id: string): Promise<void> {
    if (!this.attachments.has(id)) throw new ApiError(404, 'NOT_FOUND', 'Attachment not found');
    this.attachments.delete(id);
  }
  async storeEmailOutbox(entry: NewEmailOutboxEntry): Promise<EmailOutboxEntry> {
    // Deduped by idempotencyKey: a retried job never records (or sends) twice.
    const existing = this.emailOutbox.find((e) => e.idempotencyKey === entry.idempotencyKey);
    if (existing) return existing;
    const row: EmailOutboxEntry = {
      id: randomUUID(), idempotencyKey: entry.idempotencyKey, to: entry.to,
      subject: entry.subject, text: entry.text, mode: entry.mode,
      messageId: entry.messageId ?? null, createdAt: this.now(),
    };
    this.emailOutbox.push(row);
    return row;
  }
  async listEmailOutbox(limit = 50): Promise<EmailOutboxEntry[]> {
    return [...this.emailOutbox]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
  async createActivity(a: Omit<Activity, 'id' | 'createdAt'>): Promise<Activity> {
    const row: Activity = { ...a, id: randomUUID(), createdAt: this.now() };
    this.activities.push(row);
    return row;
  }
  async listActivity(organizationId: string, limit = 50, filter?: ActivityFilter): Promise<Activity[]> {
    let rows = this.activities.filter((a) => a.organizationId === organizationId);
    if (filter?.actorId) rows = rows.filter((a) => a.actorId === filter.actorId);
    if (filter?.entityType) rows = rows.filter((a) => a.entityType === filter.entityType);
    if (filter?.entityId) rows = rows.filter((a) => a.entityId === filter.entityId);
    return rows.slice(-limit).reverse();
  }
  async storeNotification(n: NewNotification): Promise<Notification> {
    if (n.idempotencyKey) {
      const existing = this.notifications.find((x) => x.userId === n.userId && x.idempotencyKey === n.idempotencyKey);
      if (existing) return existing;
    }
    const row: Notification = {
      id: randomUUID(), organizationId: n.organizationId, userId: n.userId, type: n.type,
      title: n.title, body: n.body, entityType: n.entityType, entityId: n.entityId,
      idempotencyKey: n.idempotencyKey, readAt: null, createdAt: this.now(),
    };
    this.notifications.push(row);
    return row;
  }
  async listNotificationsForUser(userId: string, limit = 50): Promise<Notification[]> {
    return this.notifications
      .filter((n) => n.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  }
  async storeRefreshToken(t: RefreshToken): Promise<void> { this.refreshTokens.set(t.tokenHash, t); }
  async findRefreshToken(tokenHash: string): Promise<RefreshToken | null> { return this.refreshTokens.get(tokenHash) ?? null; }
  async revokeRefreshToken(tokenHash: string): Promise<void> {
    const t = this.refreshTokens.get(tokenHash);
    if (t) this.refreshTokens.set(tokenHash, { ...t, revoked: true });
  }
  async revokeRefreshTokenFamily(familyId: string): Promise<void> {
    for (const [hash, t] of this.refreshTokens) {
      if (t.familyId === familyId) this.refreshTokens.set(hash, { ...t, revoked: true });
    }
  }
  async createWebhook(w: NewWebhook): Promise<Webhook> {
    const row: Webhook = { id: randomUUID(), organizationId: w.organizationId, url: w.url, events: [...w.events], secret: w.secret, createdAt: this.now() };
    this.webhooks.set(row.id, row);
    return row;
  }
  async listWebhooks(organizationId: string): Promise<Webhook[]> {
    return [...this.webhooks.values()]
      .filter((w) => w.organizationId === organizationId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }
  async findWebhookById(id: string): Promise<Webhook | null> { return this.webhooks.get(id) ?? null; }
  async deleteWebhook(id: string): Promise<void> {
    if (!this.webhooks.has(id)) throw new ApiError(404, 'NOT_FOUND', 'Webhook not found');
    this.webhooks.delete(id);
  }
  async storeInboundEvent(e: { eventId: string; type: string; payload: unknown }): Promise<InboundEvent> {
    const existing = this.inboundEvents.get(e.eventId);
    if (existing) return existing;
    const row: InboundEvent = { eventId: e.eventId, type: e.type, payload: e.payload, receivedAt: this.now() };
    this.inboundEvents.set(e.eventId, row);
    return row;
  }
  async hasInboundEvent(eventId: string): Promise<boolean> { return this.inboundEvents.has(eventId); }
  async getOrgBilling(organizationId: string): Promise<OrgBilling | null> {
    return this.orgBilling.get(organizationId) ?? null;
  }
  async updateOrgBilling(organizationId: string, patch: OrgBillingPatch): Promise<OrgBilling> {
    const current = this.orgBilling.get(organizationId) ?? { plan: 'free', status: 'none' };
    const updated: OrgBilling = { ...current, ...patch };
    this.orgBilling.set(organizationId, updated);
    return updated;
  }
  async storeStripeEvent(event: { eventId: string; type: string }): Promise<void> {
    this.stripeEvents.add(event.eventId);
  }
  async hasStripeEvent(eventId: string): Promise<boolean> {
    return this.stripeEvents.has(eventId);
  }
  async close(): Promise<void> { /* nothing to close */ }
}
