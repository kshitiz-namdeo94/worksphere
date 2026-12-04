export type Role = 'platform_admin' | 'org_owner' | 'project_manager' | 'member' | 'auditor';
export type TaskStatus = 'todo' | 'in_progress' | 'in_review' | 'done' | 'blocked';
export type TaskPriority = 'low' | 'medium' | 'high' | 'urgent';
export type ProjectStatus = 'active' | 'archived' | 'completed';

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
/**
 * Attachment metadata only. No file bytes are stored by the API in Step 2 —
 * `storageKey` is a placeholder key the object-storage integration
 * (Assessment 08) will resolve later. See docs/DATABASE.md.
 */
export interface Attachment {
  id: string; taskId: string; organizationId: string; fileName: string; storageKey: string;
  contentType?: string | null; sizeBytes?: number | null; uploadedBy?: string | null; createdAt: string;
}
export interface Activity { id: string; organizationId: string; actorId?: string | null; entityType: string; entityId: string; action: string; changes?: unknown; createdAt: string; }
/** Outbound webhook subscription (Assessment 08). `secret` is returned once, on creation, and never in list responses. */
export interface Webhook {
  id: string; organizationId: string; url: string;
  events: string[]; secret: string; createdAt: string;
}
export interface NewWebhook { organizationId: string; url: string; events: string[]; secret: string; }
/** A processed inbound webhook event, kept for dedup (Assessment 08). */
export interface InboundEvent { eventId: string; type: string; payload: unknown; receivedAt: string; }
/** In-app notification (Assessment 07). Stored in the `notifications` table: type + payload JSONB. */
export interface Notification {
  id: string; organizationId: string; userId: string; type: string;
  title: string; body?: string; entityType?: string; entityId?: string;
  /** Stable key that dedups retries/redeliveries of the same event. */
  idempotencyKey?: string; readAt?: string | null; createdAt: string;
}
/** Stored billing state for one organisation (Assessment 08, Stripe test mode only).
 *  `plan` is 'free' until a checkout.session.completed webhook upgrades it to 'pro';
 *  `status` is 'none' until a subscription exists, then Stripe's subscription status
 *  ('active', 'cancelled', …). No payment is ever taken outside Stripe test mode. */
export interface OrgBilling {
  plan: string;
  status: string;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
}
export interface OrgBillingPatch {
  plan?: string;
  status?: string;
  stripeCustomerId?: string;
  stripeSubscriptionId?: string;
}
export interface NewNotification {
  organizationId: string; userId: string; type: string; title: string;
  body?: string; entityType?: string; entityId?: string; idempotencyKey?: string; event?: string;
}
/**
 * Email outbox row (Assessment 08). This is a RECORD of an email send
 * attempt, not proof of delivery: `mode: 'log'` means the email was
 * recorded locally and NOT sent; `mode: 'smtp'` means the SMTP provider
 * accepted it. Deduped by idempotencyKey.
 */
export interface EmailOutboxEntry {
  id: string; idempotencyKey: string; to: string; subject: string; text: string;
  mode: 'smtp' | 'log'; messageId?: string | null; createdAt: string;
}
export interface NewEmailOutboxEntry {
  idempotencyKey: string; to: string; subject: string; text: string;
  mode: 'smtp' | 'log'; messageId?: string;
}
/** A refresh token belongs to one family: all tokens issued from one login/refresh chain. */
export interface RefreshToken { userId: string; tokenHash: string; familyId: string; expiresAt: number; revoked: boolean; }

export interface TaskFilter {
  status?: string; search?: string; assigneeId?: string; priority?: string;
  dueDate?: string; dueBefore?: string; dueAfter?: string; parentTaskId?: string;
  sortBy?: 'due_date' | 'created_at'; sortOrder?: 'asc' | 'desc';
}
export interface ProjectFilter {
  search?: string; status?: string;
  sortBy?: 'name' | 'created_at'; sortOrder?: 'asc' | 'desc';
}
export interface ActivityFilter { actorId?: string; entityType?: string; entityId?: string; }

/** One interface, two implementations: MemoryStore (no DATABASE_URL) and PostgresStore. */
export interface Store {
  /** Which store this instance actually is — /ready reports this, not the global env, so a MemoryStore app still reports 'memory' even when DATABASE_URL is set for another suite in the same CI job. */
  readonly kind: 'memory' | 'postgres';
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
  listProjects(organizationId: string, filter?: ProjectFilter): Promise<Project[]>;
  findProjectById(id: string): Promise<Project | null>;
  updateProject(id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'status'>>): Promise<Project>;
  deleteProject(id: string): Promise<void>;
  createMilestone(organizationId: string, projectId: string, title: string, dueDate?: string): Promise<Milestone>;
  listMilestones(projectId: string): Promise<Milestone[]>;
  createTask(t: Omit<Task, 'id' | 'version' | 'createdAt' | 'updatedAt'>): Promise<Task>;
  listTasks(projectId: string, filter?: TaskFilter): Promise<Task[]>;
  listSubtasks(parentTaskId: string): Promise<Task[]>;
  findTaskById(id: string): Promise<Task | null>;
  /** Throws ApiError 409 STALE_TASK_VERSION when expectedVersion does not match. */
  updateTaskOptimistic(id: string, expectedVersion: number, patch: Partial<Pick<Task, 'title' | 'description' | 'status' | 'priority' | 'assigneeId' | 'dueDate'>>): Promise<Task>;
  deleteTask(id: string): Promise<void>;
  createComment(taskId: string, organizationId: string, authorId: string, body: string): Promise<Comment>;
  listComments(taskId: string): Promise<Comment[]>;
  createAttachment(a: Omit<Attachment, 'id' | 'createdAt'>): Promise<Attachment>;
  listAttachments(taskId: string): Promise<Attachment[]>;
  findAttachmentById(id: string): Promise<Attachment | null>;
  /** Update storage fields after bytes are stored (Assessment 08). Throws 404 when the attachment does not exist. */
  updateAttachment(id: string, patch: Partial<Pick<Attachment, 'storageKey' | 'sizeBytes' | 'contentType'>>): Promise<Attachment>;
  deleteAttachment(id: string): Promise<void>;
  /** Record an email send attempt; when idempotencyKey matches an existing row, returns that row instead of storing twice. */
  storeEmailOutbox(entry: NewEmailOutboxEntry): Promise<EmailOutboxEntry>;
  listEmailOutbox(limit?: number): Promise<EmailOutboxEntry[]>;
  createActivity(a: Omit<Activity, 'id' | 'createdAt'>): Promise<Activity>;
  listActivity(organizationId: string, limit?: number, filter?: ActivityFilter): Promise<Activity[]>;
  /** Stores a notification; when idempotencyKey matches an existing row for the same user, returns that row instead of creating a duplicate. */
  storeNotification(n: NewNotification): Promise<Notification>;
  listNotificationsForUser(userId: string, limit?: number): Promise<Notification[]>;
  storeRefreshToken(t: RefreshToken): Promise<void>;
  findRefreshToken(tokenHash: string): Promise<RefreshToken | null>;
  revokeRefreshToken(tokenHash: string): Promise<void>;
  /** Revoke every token in one refresh-token family (reuse detection). */
  revokeRefreshTokenFamily(familyId: string): Promise<void>;
  /** Outbound webhooks (Assessment 08). */
  createWebhook(w: NewWebhook): Promise<Webhook>;
  listWebhooks(organizationId: string): Promise<Webhook[]>;
  findWebhookById(id: string): Promise<Webhook | null>;
  deleteWebhook(id: string): Promise<void>;
  /** Inbound webhook dedup (Assessment 08): storing an already-seen eventId is a no-op. */
  storeInboundEvent(e: { eventId: string; type: string; payload: unknown }): Promise<InboundEvent>;
  hasInboundEvent(eventId: string): Promise<boolean>;
  /** Billing (Assessment 08, Stripe test mode only). getOrgBilling returns null
   *  when nothing has been stored yet — callers treat that as plan 'free', status 'none'. */
  getOrgBilling(organizationId: string): Promise<OrgBilling | null>;
  updateOrgBilling(organizationId: string, patch: OrgBillingPatch): Promise<OrgBilling>;
  /** Idempotency for Stripe webhook events: a processed event id is recorded
   *  so a replayed delivery is answered { deduped: true } without re-applying. */
  storeStripeEvent(event: { eventId: string; type: string }): Promise<void>;
  hasStripeEvent(eventId: string): Promise<boolean>;
  close(): Promise<void>;
}

export function paginate<T>(items: T[], page: number, limit: number): { data: T[]; pagination: { page: number; limit: number; total: number; totalPages: number } } {
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const start = (page - 1) * limit;
  return { data: items.slice(start, start + limit), pagination: { page, limit, total, totalPages } };
}

/** Shared task sorting: due_date ascending puts undated tasks last; created_at is the stable default. */
export function sortTasks(tasks: Task[], sortBy: 'due_date' | 'created_at' = 'created_at', sortOrder: 'asc' | 'desc' = 'asc'): Task[] {
  const dir = sortOrder === 'desc' ? -1 : 1;
  return [...tasks].sort((a, b) => {
    if (sortBy === 'due_date') {
      if (!a.dueDate && !b.dueDate) return a.createdAt.localeCompare(b.createdAt) * dir;
      if (!a.dueDate) return 1;
      if (!b.dueDate) return -1;
      return a.dueDate.localeCompare(b.dueDate) * dir || a.createdAt.localeCompare(b.createdAt);
    }
    return a.createdAt.localeCompare(b.createdAt) * dir;
  });
}

export function sortProjects(projects: Project[], sortBy: 'name' | 'created_at' = 'created_at', sortOrder: 'asc' | 'desc' = 'desc'): Project[] {
  const dir = sortOrder === 'desc' ? -1 : 1;
  return [...projects].sort((a, b) => (sortBy === 'name'
    ? a.name.localeCompare(b.name) * dir
    : a.createdAt.localeCompare(b.createdAt) * dir));
}
