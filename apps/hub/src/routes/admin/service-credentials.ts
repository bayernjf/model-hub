import type { DatabaseSync } from 'node:sqlite';
import { Hono, type Context } from 'hono';
import { clientIp } from '../../auth/request.js';
import {
  requireAdmin,
  requireOwner,
  type AppEnv,
} from '../../auth/middleware.js';
import { writeAudit } from '../../audit.js';
import type { HubConfig } from '../../config.js';
import type { ProjectRepository } from '../../repositories/projects.js';
import {
  ServiceCredentialConflictError,
  type ServiceCredentialRepository,
} from '../../repositories/service-credentials.js';
import {
  validateServiceCredentialCreate,
  validateServiceCredentialUpdate,
  ValidationError,
} from '../../validation.js';

function validationResponse(c: Context, err: ValidationError) {
  return c.json(
    {
      error: {
        code: 'validation_error',
        field: err.field,
        message: err.message,
      },
    },
    400,
  );
}

// Service-identity grants for one caller service (the :projectId project).
// The credential JWT itself is stateless and minted by the pub pull endpoint;
// these endpoints manage the durable authorization records.
export function serviceCredentialRoutes(
  config: HubConfig,
  db: DatabaseSync,
  projectRepo: ProjectRepository,
  repo: ServiceCredentialRepository,
): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireAdmin(config));

  const actor = (c: Context) => c.get('session')?.username ?? 'unknown';
  // The :projectId comes from the mount path in app.ts, not from a route
  // pattern inside this file, so Hono types it as optional here. An empty
  // string resolves to no project and yields 404 below.
  const projectIdOf = (c: Context): string => c.req.param('projectId') ?? '';

  routes.get('/', (c) => {
    const projectId = projectIdOf(c);
    if (!projectRepo.get(projectId)) {
      return c.json({ error: { code: 'not_found' } }, 404);
    }
    return c.json({ service_credentials: repo.listByProject(projectId) });
  });

  routes.post('/', requireOwner(), async (c) => {
    const projectId = projectIdOf(c);
    if (!projectRepo.get(projectId)) {
      return c.json({ error: { code: 'not_found' } }, 404);
    }
    try {
      const input = validateServiceCredentialCreate(
        await c.req.json().catch(() => null),
      );
      const cred = repo.create(projectId, input);
      writeAudit(db, {
        actor: actor(c),
        action: 'service_credential.create',
        targetType: 'service_credential',
        targetId: cred.id,
        result: 'success',
        ip: clientIp(c),
      });
      return c.json({ service_credential: cred }, 201);
    } catch (err) {
      if (err instanceof ValidationError) return validationResponse(c, err);
      if (err instanceof ServiceCredentialConflictError) {
        return c.json({ error: { code: 'conflict', message: err.message } }, 409);
      }
      throw err;
    }
  });

  // Update exactly one of {enabled} (revoke/restore) or {scopes} (re-grant).
  routes.patch('/:credId', requireOwner(), async (c) => {
    const existing = repo.get(c.req.param('credId'));
    if (!existing) return c.json({ error: { code: 'not_found' } }, 404);

    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }
    const hasEnabled = body.enabled !== undefined;
    const hasScopes = body.scopes !== undefined;
    if (hasEnabled === hasScopes) {
      return c.json(
        {
          error: {
            code: 'validation_error',
            field: 'body',
            message: 'provide exactly one of enabled or scopes',
          },
        },
        400,
      );
    }

    try {
      if (hasEnabled) {
        if (typeof body.enabled !== 'boolean') {
          return c.json(
            { error: { code: 'validation_error', field: 'enabled' } },
            400,
          );
        }
        const ok = repo.setEnabled(existing.id, body.enabled);
        if (!ok) return c.json({ error: { code: 'not_found' } }, 404);
        writeAudit(db, {
          actor: actor(c),
          action: body.enabled
            ? 'service_credential.enable'
            : 'service_credential.disable',
          targetType: 'service_credential',
          targetId: existing.id,
          result: 'success',
          ip: clientIp(c),
        });
        return c.json({ service_credential: repo.get(existing.id) });
      }

      const patch = validateServiceCredentialUpdate(body, existing.audience);
      const updated = repo.update(existing.id, patch);
      writeAudit(db, {
        actor: actor(c),
        action: 'service_credential.update',
        targetType: 'service_credential',
        targetId: existing.id,
        result: 'success',
        ip: clientIp(c),
      });
      return c.json({ service_credential: updated });
    } catch (err) {
      if (err instanceof ValidationError) return validationResponse(c, err);
      throw err;
    }
  });

  routes.delete('/:credId', requireOwner(), (c) => {
    const credId = c.req.param('credId');
    if (!repo.get(credId)) return c.json({ error: { code: 'not_found' } }, 404);
    const ok = repo.delete(credId);
    if (!ok) return c.json({ error: { code: 'not_found' } }, 404);
    writeAudit(db, {
      actor: actor(c),
      action: 'service_credential.delete',
      targetType: 'service_credential',
      targetId: credId,
      result: 'success',
      ip: clientIp(c),
    });
    return c.json({ ok: true });
  });

  return routes;
}
