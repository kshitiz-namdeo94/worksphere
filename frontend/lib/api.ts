const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';

export class ApiError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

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
