import { config } from '../config';
import { ApiError } from '../errors';

/** The four analytics kinds the FastAPI service computes. */
export type AnalyticsKind = 'project-health' | 'workload' | 'cycle-time' | 'delivery';

/** One task as the analytics service expects it (snake_case, date parts only). */
export interface AnalyticsTaskInput {
  id: string;
  title: string;
  status: string;
  assignee?: string | null;
  due_date?: string | null;
  created_at?: string | null;
  completed_at?: string | null;
}

/**
 * Analytics client contract. `fetchAnalytics` returns the FastAPI `data`
 * payload for the kind (not the whole `{ success, data }` envelope), and
 * throws an ApiError with code ANALYTICS_UNAVAILABLE (503) when the service
 * cannot be reached, is not configured, or answers with a non-2xx status.
 * Tests pass a fake implementing this interface via AppOptions.analyticsClient.
 */
export interface AnalyticsClient {
  fetchAnalytics(kind: AnalyticsKind, tasks: AnalyticsTaskInput[], referenceDate?: string): Promise<unknown>;
}

const PATHS: Record<AnalyticsKind, string> = {
  'project-health': '/api/v1/analytics/project-health',
  workload: '/api/v1/analytics/workload',
  'cycle-time': '/api/v1/analytics/cycle-time',
  delivery: '/api/v1/analytics/delivery',
};

/** 503 the routes render when the analytics service cannot serve a request. */
export const analyticsUnavailable = (message = 'Analytics service is unavailable') =>
  new ApiError(503, 'ANALYTICS_UNAVAILABLE', message);

/** Default client: POSTs to the FastAPI service with X-Service-Key, 5s timeout. */
export function createAnalyticsClient(options: { baseUrl?: string; serviceApiKey?: string; timeoutMs?: number } = {}): AnalyticsClient {
  const baseUrl = (options.baseUrl ?? config.analyticsUrl).replace(/\/$/, '');
  const serviceApiKey = options.serviceApiKey ?? config.serviceApiKey;
  const timeoutMs = options.timeoutMs ?? 5000;

  return {
    async fetchAnalytics(kind, tasks, referenceDate): Promise<unknown> {
      if (!serviceApiKey) throw analyticsUnavailable('Analytics service is not configured');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const res = await fetch(`${baseUrl}${PATHS[kind]}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Service-Key': serviceApiKey },
          body: JSON.stringify({ tasks, ...(referenceDate ? { reference_date: referenceDate } : {}) }),
          signal: controller.signal,
        });
        if (!res.ok) throw analyticsUnavailable(`Analytics service returned ${res.status}`);
        const body = (await res.json()) as { data?: unknown };
        return body && typeof body === 'object' && 'data' in body ? body.data : body;
      } catch (e) {
        if (e instanceof ApiError) throw e;
        throw analyticsUnavailable(e instanceof Error && e.name === 'AbortError'
          ? 'Analytics service timed out'
          : 'Analytics service is unreachable');
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
