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
import {
  SlugConflictError,
  type ProjectRepository,
} from '../../repositories/projects.js';
import {
  validateProjectCreate,
  validateProjectUpdate,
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

export function projectRoutes(
  config: HubConfig,
  db: DatabaseSync,
  repo: ProjectRepository,
): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireAdmin(config));

  routes.get('/', (c) => c.json({ projects: repo.list() }));

  routes.get('/:id', (c) => {
    const project = repo.get(c.req.param('id'));
    if (!project) return c.json({ error: { code: 'not_found' } }, 404);
    return c.json({ project });
  });

  routes.post('/', requireOwner(), async (c) => {
    try {
      const input = validateProjectCreate(
        await c.req.json().catch(() => null),
      );
      const project = repo.create(input);
      writeAudit(db, {
        actor: c.get('session')?.username ?? 'unknown',
        action: 'project.create',
        targetType: 'project',
        targetId: project.id,
        result: 'success',
        ip: clientIp(c),
      });
      return c.json({ project }, 201);
    } catch (err) {
      if (err instanceof ValidationError) return validationResponse(c, err);
      if (err instanceof SlugConflictError) {
        return c.json({ error: { code: 'slug_conflict' } }, 409);
      }
      throw err;
    }
  });

  routes.patch('/:id', requireOwner(), async (c) => {
    try {
      const patch = validateProjectUpdate(
        await c.req.json().catch(() => null),
      );
      const project = repo.update(c.req.param('id'), patch);
      if (!project) return c.json({ error: { code: 'not_found' } }, 404);
      writeAudit(db, {
        actor: c.get('session')?.username ?? 'unknown',
        action: 'project.update',
        targetType: 'project',
        targetId: project.id,
        result: 'success',
        ip: clientIp(c),
      });
      return c.json({ project });
    } catch (err) {
      if (err instanceof ValidationError) return validationResponse(c, err);
      throw err;
    }
  });

  // Purge the append-only usage history for a project. Project deletion refuses
  // while any usage rows remain, so the owner decides explicitly to discard
  // them instead of leaving orphan rows behind.
  routes.delete('/:id/usage', requireOwner(), (c) => {
    const id = c.req.param('id');
    if (!repo.get(id)) return c.json({ error: { code: 'not_found' } }, 404);
    const deleted = repo.deleteUsage(id);
    writeAudit(db, {
      actor: c.get('session')?.username ?? 'unknown',
      action: 'project.purge_usage',
      targetType: 'project',
      targetId: id,
      result: 'success',
      ip: clientIp(c),
      detail: JSON.stringify({ usage_events: deleted }),
    });
    return c.json({ ok: true, deleted });
  });

  routes.delete('/:id', requireOwner(), (c) => {
    const id = c.req.param('id');
    if (!repo.get(id)) return c.json({ error: { code: 'not_found' } }, 404);
    // Name every remaining dependency instead of returning a raw 500; usage is
    // counted too because deleting the project must not orphan the ledger.
    const deps = repo.dependentCounts(id);
    const remaining = Object.entries(deps)
      .filter(([, n]) => n > 0)
      .map(([kind, n]) => `${n} ${kind.replace('_', ' ')}`);
    if (remaining.length > 0) {
      const usageHint =
        deps.usage_events > 0
          ? `; purge usage first: DELETE /api/admin/projects/${id}/usage`
          : '';
      return c.json(
        {
          error: {
            code: 'conflict',
            message: `project still has ${remaining.join(', ')}; remove them before deleting the project${usageHint}`,
          },
        },
        409,
      );
    }
    const ok = repo.delete(id);
    if (!ok) return c.json({ error: { code: 'not_found' } }, 404);
    writeAudit(db, {
      actor: c.get('session')?.username ?? 'unknown',
      action: 'project.delete',
      targetType: 'project',
      targetId: id,
      result: 'success',
      ip: clientIp(c),
    });
    return c.json({ ok: true });
  });

  // Mint (or rotate) a project token. The plaintext token is returned in this
  // response exactly once; only the hash is stored.
  routes.post('/:id/rotate-token', requireOwner(), (c) => {
    const result = repo.rotateToken(c.req.param('id'));
    if (!result) return c.json({ error: { code: 'not_found' } }, 404);
    writeAudit(db, {
      actor: c.get('session')?.username ?? 'unknown',
      action: 'project.rotate_token',
      targetType: 'token',
      targetId: result.view.id,
      result: 'success',
      ip: clientIp(c),
    });
    return c.json(
      { token: result.token, token_view: result.view },
      201,
    );
  });

  // Delete a token outright. Disabling is reversible; this is the cleanup
  // operation for tokens that should never authenticate again.
  routes.delete('/tokens/:tokenId', requireOwner(), (c) => {
    const id = c.req.param('tokenId');
    const removed = repo.deleteToken(id);
    if (!removed) return c.json({ error: { code: 'not_found' } }, 404);
    writeAudit(db, {
      actor: c.get('session')?.username ?? 'unknown',
      action: 'project.delete_token',
      targetType: 'token',
      targetId: id,
      result: 'success',
      ip: clientIp(c),
      detail: JSON.stringify({
        project_id: removed.projectId,
        token_hint: removed.view.token_hint,
      }),
    });
    return c.json({ ok: true, token_view: removed.view });
  });

  // Enable or disable a token (revocation).
  routes.patch('/tokens/:tokenId', requireOwner(), async (c) => {
    let body: { enabled?: unknown };
    try {
      body = (await c.req.json()) as { enabled?: unknown };
    } catch {
      body = {};
    }
    if (typeof body.enabled !== 'boolean') {
      return c.json(
        { error: { code: 'validation_error', field: 'enabled' } },
        400,
      );
    }
    const ok = repo.setTokenEnabled(c.req.param('tokenId'), body.enabled);
    if (!ok) return c.json({ error: { code: 'not_found' } }, 404);
    return c.json({ ok: true });
  });

  return routes;
}
