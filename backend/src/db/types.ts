export type Role = 'platform_admin' | 'org_owner' | 'project_manager' | 'member' | 'auditor';
export type TaskStatus = 'todo' | 'in_progress' | 'in_review' | 'done' | 'blocked';

export interface User { id: string; email: string; passwordHash: string; fullName: string; createdAt: string; }
export interface Org { id: string; name: string; slug: string; createdAt: string; }
export interface Membership { id: string; organizationId: string; userId: string; role: Role; }
export interface Invitation { id: string; organizationId: string; email: string; role: Role; tokenHash: string; status: string; expiresAt: string; invitedBy: string; }
export interface Project { id: string; organizationId: string; name: string; description?: string; status: string; ownerId: string; createdAt: string; }
export interface Milestone { id: string; projectId: string; organizationId: string; title: string; dueDate?: string; status: string; }
export interface Task {
  id: string; organizationId: string; projectId: string; parentTaskId?: string | null;
  title: string; description?: string; status: TaskStatus; priority: string;
  assigneeId?: string | null; dueDate?: string | null; version: number;
  createdAt: string; updatedAt: string;
}
export interface Comment { id: string; taskId: string; organizationId: string; authorId: string; body: string; createdAt: string; }
export interface Activity { id: string; organizationId: string; actorId?: string | null; entityType: string; entityId: string; action: string; changes?: unknown; createdAt: string; }
export interface RefreshToken { userId: string; tokenHash: string; expiresAt: number; revoked: boolean; }

/** One interface, two implementations: MemoryStore (no DATABASE_URL) and PostgresStore. */
export interface Store {
  createUser(email: string, passwordHash: string, fullName: string): Promise<User>;
  findUserByEmail(email: string): Promise<User | null>;
  findUserById(id: string): Promise<User | null>;
  createOrg(name: string, slug: string, ownerId: string): Promise<Org>;
  findOrgById(id: string): Promise<Org | null>;
  listOrgsForUser(userId: string): Promise<Array<{ org: Org; role: Role }>>;
  addMembership(organizationId: string, userId: string, role: Role): Promise<Membership>;
  getMembership(organizationId: string, userId: string): Promise<Membership | null>;
  createInvitation(inv: Omit<Invitation, 'id' | 'status'>): Promise<Invitation>;
  listInvitations(organizationId: string): Promise<Invitation[]>;
  createProject(organizationId: string, name: string, description: string | undefined, ownerId: string): Promise<Project>;
  listProjects(organizationId: string): Promise<Project[]>;
  findProjectById(id: string): Promise<Project | null>;
  createMilestone(organizationId: string, projectId: string, title: string, dueDate?: string): Promise<Milestone>;
  listMilestones(projectId: string): Promise<Milestone[]>;
  createTask(t: Omit<Task, 'id' | 'version' | 'createdAt' | 'updatedAt'>): Promise<Task>;
  listTasks(projectId: string, filter?: { status?: string }): Promise<Task[]>;
  findTaskById(id: string): Promise<Task | null>;
  /** Throws ApiError 409 STALE_TASK_VERSION when expectedVersion does not match. */
  updateTaskOptimistic(id: string, expectedVersion: number, patch: Partial<Pick<Task, 'title' | 'description' | 'status' | 'priority' | 'assigneeId' | 'dueDate'>>): Promise<Task>;
  createComment(taskId: string, organizationId: string, authorId: string, body: string): Promise<Comment>;
  listComments(taskId: string): Promise<Comment[]>;
  createActivity(a: Omit<Activity, 'id' | 'createdAt'>): Promise<Activity>;
  listActivity(organizationId: string, limit?: number): Promise<Activity[]>;
  storeRefreshToken(t: RefreshToken): Promise<void>;
  findRefreshToken(tokenHash: string): Promise<RefreshToken | null>;
  revokeRefreshToken(tokenHash: string): Promise<void>;
  close(): Promise<void>;
}

export function paginate<T>(items: T[], page: number, limit: number): { data: T[]; pagination: { page: number; limit: number; total: number; totalPages: number } } {
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const start = (page - 1) * limit;
  return { data: items.slice(start, start + limit), pagination: { page, limit, total, totalPages } };
}
