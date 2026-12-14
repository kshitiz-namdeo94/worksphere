import request from 'supertest';
import { createApp } from '../src/app';
import { MemoryStore } from '../src/db/memory';

/**
 * API documentation routes (Assessment 13): Swagger UI at /api-docs and
 * the raw spec at /openapi.yaml. Both are public — no JWT, no rate limit.
 */
describe('docs', () => {
  it('GET /api-docs returns Swagger UI HTML (redirects to the trailing slash, as express.static does)', async () => {
    const res = await request(createApp(new MemoryStore())).get('/api-docs').redirects(1);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/text\/html/);
    expect(res.text).toContain('swagger-ui');
  });

  it('GET /api-docs/ (trailing slash) also returns Swagger UI HTML', async () => {
    const res = await request(createApp(new MemoryStore())).get('/api-docs/');
    expect(res.status).toBe(200);
    expect(res.text).toContain('swagger-ui');
  });

  it('GET /openapi.yaml returns the OpenAPI spec', async () => {
    const res = await request(createApp(new MemoryStore())).get('/openapi.yaml');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/yaml/);
    expect(res.text).toContain('openapi: 3.0.3');
    expect(res.text).toContain('title: WorkSphere API');
    expect(res.text).toContain('/auth/register');
  });

  it('docs routes need no authentication', async () => {
    const api = request(createApp(new MemoryStore()));
    const docs = await api.get('/api-docs').redirects(1);
    const spec = await api.get('/openapi.yaml');
    expect(docs.status).toBe(200);
    expect(spec.status).toBe(200);
  });
});
