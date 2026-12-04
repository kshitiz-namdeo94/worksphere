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

// Analytics responses (Step 3) — proxied from the FastAPI analytics service via the Node API.
export interface ProjectHealth { total_tasks: number; done_tasks: number; overdue_tasks: number; completion_rate: number; overdue_rate: number; health: string; }
export interface WorkloadEntry { total: number; done: number; in_progress: number; overdue: number; }
export interface Workload { by_assignee: Record<string, WorkloadEntry>; }
export interface CycleTime { count: number; average_days: number | null; median_days: number | null; }
export interface Delivery { total: number; completed: number; on_time: number; late: number; on_time_rate: number; throughput: { last_7_days: number; last_28_days: number }; average_days: number | null; median_days: number | null; }
