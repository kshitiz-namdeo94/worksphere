import { access, readFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import swaggerUi from 'swagger-ui-express';
import { ApiError } from '../errors';

/**
 * API documentation routes (Assessment 13).
 *
 *  GET /api-docs     — Swagger UI for the Node API, served from
 *                      openapi/openapi.yaml (the UI fetches the spec from
 *                      GET /openapi.yaml, so the page always shows the
 *                      spec as committed — no YAML parsing in the API).
 *  GET /openapi.yaml — the raw OpenAPI spec.
 *
 * Both are public (no JWT, no rate limit) and read-only. If the spec
 * file is missing — for example a deployment that did not include the
 * openapi/ directory — both endpoints answer 503 DOCS_UNAVAILABLE
 * instead of crashing the API. The file is read per request, so a
 * regenerated spec is served without restarting.
 */

/**
 * Absolute path of the OpenAPI spec in the repo. From src/routes (tsx)
 * and from dist/routes (compiled) this is ../../../openapi/openapi.yaml.
 */
export const OPENAPI_SPEC_PATH = path.resolve(__dirname, '../../../openapi/openapi.yaml');

export function docsRoutes(): Router {
  const r = Router();

  async function specExists(): Promise<boolean> {
    try {
      await access(OPENAPI_SPEC_PATH, fsConstants.R_OK);
      return true;
    } catch {
      return false;
    }
  }

  r.get('/openapi.yaml', async (_req, res, next) => {
    try {
      const text = await readFile(OPENAPI_SPEC_PATH, 'utf8');
      res.type('text/yaml; charset=utf-8').send(text);
    } catch {
      next(new ApiError(503, 'DOCS_UNAVAILABLE', 'API documentation is not available'));
    }
  });

  r.use(
    '/api-docs',
    async (_req: Request, _res: Response, next: NextFunction) => {
      if (await specExists()) return next();
      return next(new ApiError(503, 'DOCS_UNAVAILABLE', 'API documentation is not available'));
    },
    swaggerUi.serve,
    swaggerUi.setup(undefined, { swaggerUrl: '/openapi.yaml', customSiteTitle: 'WorkSphere API' }),
  );

  return r;
}
