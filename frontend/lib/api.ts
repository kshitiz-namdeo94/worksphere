const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** Origin of the API server (API_URL without the /api/v1 suffix) — the Socket.IO server lives here. */
export const API_ORIGIN = API_URL.replace(/\/api\/v1\/?$/, '');

/** Fetch wrapper: adds the access token and a request ID; throws ApiError with the server message. */
export async function apiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('ws-access-token') : null;
  const res = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'X-Request-Id': crypto.randomUUID(),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body?.error?.message ?? `Request failed (${res.status})`);
  return body.data as T;
}

export interface Org { id: string; name: string; slug: string; }
export interface OrgWithRole { org: Org; role: string; }
export interface Project { id: string; organizationId: string; name: string; description?: string; status: string; }
export interface Task { id: string; title: string; description?: string; status: string; priority: string; version: number; assigneeId?: string | null; dueDate?: string | null; parentTaskId?: string | null; subtasks?: Task[]; }
export interface Attachment { id: string; taskId: string; fileName: string; storageKey: string; contentType?: string | null; sizeBytes?: number | null; createdAt: string; }

// Outbound webhooks (Step 5, Assessment 08). The secret is returned only
// on creation (createWebhook); list responses never include it.
export interface OrgWebhook { id: string; organizationId: string; url: string; events: string[]; createdAt: string; }
export interface CreatedWebhook extends OrgWebhook { secret: string; }
export const WEBHOOK_EVENTS = ['task.created', 'task.updated', 'task.deleted', 'comment.added'] as const;

// Billing (Step 5, Assessment 08) — Stripe test mode only, never real money.
export interface BillingSubscription { plan: string; status: string; stripeCustomerId?: string; stripeSubscriptionId?: string; }
export interface CheckoutResponse { checkoutUrl: string; sessionId: string; }

export async function listWebhooks(orgId: string): Promise<OrgWebhook[]> {
  return apiFetch<OrgWebhook[]>(`/organizations/${orgId}/webhooks`);
}
export async function createWebhook(orgId: string, body: { url: string; events: string[] }): Promise<CreatedWebhook> {
  return apiFetch<CreatedWebhook>(`/organizations/${orgId}/webhooks`, { method: 'POST', body: JSON.stringify(body) });
}
export async function deleteWebhook(orgId: string, webhookId: string): Promise<{ deleted: boolean; id: string }> {
  return apiFetch<{ deleted: boolean; id: string }>(`/organizations/${orgId}/webhooks/${webhookId}`, { method: 'DELETE' });
}
export async function getSubscription(orgId: string): Promise<BillingSubscription> {
  return apiFetch<BillingSubscription>(`/organizations/${orgId}/billing/subscription`);
}
export async function createCheckout(orgId: string, body: { email?: string; successUrl?: string; cancelUrl?: string } = {}): Promise<CheckoutResponse> {
  return apiFetch<CheckoutResponse>(`/organizations/${orgId}/billing/checkout`, { method: 'POST', body: JSON.stringify(body) });
}

/** Raw fetch with the auth token, for non-JSON requests (file upload/download). Throws ApiError with the server message. */
async function apiFetchRaw(path: string, options: RequestInit = {}): Promise<Response> {
  const token = typeof window !== 'undefined' ? localStorage.getItem('ws-access-token') : null;
  const res = await fetch(`${API_URL}${path}`, {
    ...options,
    headers: {
      'X-Request-Id': crypto.randomUUID(),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers ?? {}),
    },
  });
  if (!res.ok) {
    const body = await res.clone().json().catch(() => ({}));
    throw new ApiError(res.status, body?.error?.message ?? `Request failed (${res.status})`);
  }
  return res;
}

/** Upload file bytes for an existing attachment (multipart field "file", max 10 MB). */
export async function uploadAttachment(taskId: string, attachmentId: string, file: File): Promise<Attachment> {
  const form = new FormData();
  form.append('file', file);
  const res = await apiFetchRaw(`/tasks/${taskId}/attachments/${attachmentId}/upload`, { method: 'POST', body: form });
  const body = await res.json().catch(() => ({}));
  return body.data as Attachment;
}

/** Download an attachment's stored bytes. Throws ApiError (404) when no bytes are stored yet. */
export async function downloadAttachment(taskId: string, attachmentId: string): Promise<Blob> {
  const res = await apiFetchRaw(`/tasks/${taskId}/attachments/${attachmentId}/download`);
  return res.blob();
}

// Analytics responses (Step 3) — proxied from the FastAPI analytics service via the Node API.
export interface ProjectHealth { total_tasks: number; done_tasks: number; overdue_tasks: number; completion_rate: number; overdue_rate: number; health: string; }
export interface WorkloadEntry { total: number; done: number; in_progress: number; overdue: number; }
export interface Workload { by_assignee: Record<string, WorkloadEntry>; }
export interface CycleTime { count: number; average_days: number | null; median_days: number | null; }
export interface Delivery { total: number; completed: number; on_time: number; late: number; on_time_rate: number; throughput: { last_7_days: number; last_28_days: number }; average_days: number | null; median_days: number | null; }
