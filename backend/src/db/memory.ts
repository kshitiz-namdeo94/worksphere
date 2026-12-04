import { randomUUID } from 'node:crypto';
import { ApiError } from '../errors';
import type { Activity, Comment, Invitation, Membership, Milestone, Org, Project, RefreshToken, Role, Store, Task, User } from './types';

/**
 * In-memory store — used ONLY when DATABASE_URL is unset.
 * Same Store interface as PostgresStore, so services/routes behave identically.
 * Data is lost on restart and is not shared between processes. Do not use in production.
 */
export class MemoryStore implements Store {
  private users = new Map<string, User>();
  private orgs = new Map<string, Org>();
  private memberships = new Map<string, Membership>();
  private invitations = new Map<string, Invitation>();
  private projects = new Map<string, Project>();
  private milestones = new Map<string, Milestone>();
  private tasks = new Map<string, Task>();
  private comments = new Map<string, Comment>();
  private activities: Activity[] = [];
  private refreshTokens = new Map<string, RefreshToken>();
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
  async listProjects(organizationId: string): Promise<Project[]> {
    return [...this.projects.values()].filter((p) => p.organizationId === organizationId);
  }
  async findProjectById(id: string): Promise<Project | null> { return this.projects.get(id) ?? null; }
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
  async listTasks(projectId: string, filter?: { status?: string }): Promise<Task[]> {
    return [...this.tasks.values()].filter((t) => t.projectId === projectId && (!filter?.status || t.status === filter.status));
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
  async createComment(taskId: string, organizationId: string, authorId: string, body: string): Promise<Comment> {
    const c: Comment = { id: randomUUID(), taskId, organizationId, authorId, body, createdAt: this.now() };
    this.comments.set(c.id, c);
    return c;
  }
  async listComments(taskId: string): Promise<Comment[]> {
    return [...this.comments.values()].filter((c) => c.taskId === taskId);
  }
  async createActivity(a: Omit<Activity, 'id' | 'createdAt'>): Promise<Activity> {
    const row: Activity = { ...a, id: randomUUID(), createdAt: this.now() };
    this.activities.push(row);
    return row;
  }
  async listActivity(organizationId: string, limit = 50): Promise<Activity[]> {
    return this.activities.filter((a) => a.organizationId === organizationId).slice(-limit).reverse();
  }
  async storeRefreshToken(t: RefreshToken): Promise<void> { this.refreshTokens.set(t.tokenHash, t); }
  async findRefreshToken(tokenHash: string): Promise<RefreshToken | null> { return this.refreshTokens.get(tokenHash) ?? null; }
  async revokeRefreshToken(tokenHash: string): Promise<void> {
    const t = this.refreshTokens.get(tokenHash);
    if (t) this.refreshTokens.set(tokenHash, { ...t, revoked: true });
  }
  async close(): Promise<void> { /* nothing to close */ }
}
