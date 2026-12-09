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
import type { IdentityRepository, UserStatus } from '../../repositories/identity.js';
import type { ProjectRepository } from '../../repositories/projects.js';

/**
 * Admin surface for the unified identity (docs/20-unified-identity.md §12).
 *
 * Products never call these: a product knows one user and asks the hub to
 * verify a token. What an operator needs is the other direction — who signed
 * up, which organization they belong to, whether that organization is allowed
 * to use a given product, and how to cut a session off. Without the product
 * grant, a freshly registered enterprise org has an empty `aud` and cannot
 * enter anything, which is the gap this closes.
 */

interface ProductAccessRow {
  project_id: string;
  slug: string;
  display_name: string;
  enabled: boolean;
}

function badRequest(c: Context, field: string, message: string) {
  return c.json({ error: { code: 'validation_error', field, message } }, 400);
}

const USER_STATUSES: ReadonlySet<string> = new Set(['active', 'disabled']);

/** Body of a product-access write: the org may use exactly these projects. */
function readProjectIds(body: unknown): string[] | null {
  if (typeof body !== 'object' || body === null) return null;
  const raw = (body as { project_ids?: unknown }).project_ids;
  if (!Array.isArray(raw)) return null;
  if (!raw.every((id): id is string => typeof id === 'string' && id.length > 0)) {
    return null;
  }
  return [...new Set(raw)];
}

export function adminIdentityRoutes(
  config: HubConfig,
  db: DatabaseSync,
  identityRepo: IdentityRepository,
  projectRepo: ProjectRepository,
): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use('*', requireAdmin(config));

  // ---- users ----------------------------------------------------------

  // The org list is inlined per user: an operator looking at a person wants to
  // know which organizations they can act in, and a second round trip per row
  // would make the table slow for no benefit at this scale.
  routes.get('/users', (c) => {
    const users = identityRepo.listUsers().map((user) => {
      const orgs = identityRepo.listMembershipsByUser(user.id).flatMap((m) => {
        const org = identityRepo.findOrgById(m.org_id);
        if (!org) return [];
        return [{ id: org.id, slug: org.slug, kind: org.kind, role: m.role }];
      });
      return { ...user, orgs };
    });
    return c.json({ users });
  });

  routes.get('/users/:id', (c) => {
    const user = identityRepo.findUserById(c.req.param('id'));
    if (!user) return c.json({ error: { code: 'not_found' } }, 404);
    const orgs = identityRepo.listMembershipsByUser(user.id).map((m) => ({
      membership: m,
      org: identityRepo.findOrgById(m.org_id),
    }));
    const sessions = identityRepo
      .listActiveSessions()
      .filter((s) => s.user_id === user.id);
    return c.json({ user, orgs, sessions });
  });

  // Disabling is the account-level kill switch: it does not delete anything, so
  // a mis-click is reversible, but login and refresh both refuse the user.
  routes.patch('/users/:id', requireOwner(), async (c) => {
    const user = identityRepo.findUserById(c.req.param('id'));
    if (!user) return c.json({ error: { code: 'not_found' } }, 404);

    const body = (await c.req.json().catch(() => null)) as { status?: unknown } | null;
    const status = body?.status;
    if (typeof status !== 'string' || !USER_STATUSES.has(status)) {
      return badRequest(c, 'status', 'expected "active" or "disabled"');
    }

    const updated = identityRepo.setUserStatus(user.id, status as UserStatus);
    if (!updated) return c.json({ error: { code: 'not_found' } }, 404);

    // A disabled account must not keep a working refresh token: revoke on the
    // way down so the next refresh fails instead of succeeding for 30 days.
    if (status === 'disabled') identityRepo.revokeAllSessionsForUser(user.id);

    writeAudit(db, {
      actor: c.get('session')?.username ?? 'unknown',
      action: 'identity.user.status',
      targetType: 'user',
      targetId: user.id,
      result: 'success',
      detail: status,
      ip: clientIp(c),
    });
    return c.json({ user: identityRepo.findUserById(user.id) });
  });

  routes.delete('/users/:id/sessions', requireOwner(), (c) => {
    const user = identityRepo.findUserById(c.req.param('id'));
    if (!user) return c.json({ error: { code: 'not_found' } }, 404);
    const revoked = identityRepo.revokeAllSessionsForUser(user.id);
    writeAudit(db, {
      actor: c.get('session')?.username ?? 'unknown',
      action: 'identity.user.revoke_sessions',
      targetType: 'user',
      targetId: user.id,
      result: 'success',
      detail: String(revoked),
      ip: clientIp(c),
    });
    return c.json({ revoked });
  });

  // ---- organizations --------------------------------------------------

  routes.get('/orgs', (c) => {
    // The product total is resolved once: the console renders "granted / total"
    // per row, and asking each row to fetch it would be N+1 for a constant.
    const totalProducts = projectRepo.list().length;
    const orgs = identityRepo.listOrgs().map((org) => ({
      ...org,
      members: identityRepo.listMembersByOrg(org.id).length,
      allowed_products: identityRepo.listAllowedProjectSlugs(org.id).length,
      total_products: totalProducts,
    }));
    return c.json({ orgs });
  });

  // Every project is listed with its grant state rather than only the enabled
  // ones: the console renders one checkbox per product, and "absent" and
  // "explicitly off" have to look different to an operator.
  routes.get('/orgs/:id', (c) => {
    const org = identityRepo.findOrgById(c.req.param('id'));
    if (!org) return c.json({ error: { code: 'not_found' } }, 404);

    const grants = new Map(
      identityRepo.listProductAccessByOrg(org.id).map((row) => [row.project_id, row.enabled]),
    );
    const productAccess: ProductAccessRow[] = projectRepo.list().map((project) => ({
      project_id: project.id,
      slug: project.slug,
      display_name: project.display_name,
      enabled: grants.get(project.id) ?? false,
    }));

    const members = identityRepo.listMembersByOrg(org.id).map((membership) => ({
      membership,
      user: identityRepo.findUserById(membership.user_id),
    }));

    return c.json({ org, members, product_access: productAccess });
  });

  // Replace semantics: the body names every product the org may use, so a
  // retry is idempotent and a product added later starts denied instead of
  // silently inheriting access from a set that was never about it.
  routes.put('/orgs/:id/product-access', requireOwner(), async (c) => {
    const org = identityRepo.findOrgById(c.req.param('id'));
    if (!org) return c.json({ error: { code: 'not_found' } }, 404);

    const projectIds = readProjectIds(await c.req.json().catch(() => null));
    if (projectIds === null) {
      return badRequest(c, 'project_ids', 'expected an array of project ids');
    }

    const known = new Set(projectRepo.list().map((project) => project.id));
    const unknown = projectIds.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      return badRequest(c, 'project_ids', `unknown project ids: ${unknown.join(', ')}`);
    }

    const wanted = new Set(projectIds);
    for (const project of projectRepo.list()) {
      identityRepo.setProductAccess(org.id, project.id, wanted.has(project.id));
    }

    writeAudit(db, {
      actor: c.get('session')?.username ?? 'unknown',
      action: 'identity.org.product_access',
      targetType: 'org',
      targetId: org.id,
      result: 'success',
      detail: projectIds.join(','),
      ip: clientIp(c),
    });

    return c.json({
      org_id: org.id,
      allowed_products: identityRepo.listAllowedProjectSlugs(org.id),
    });
  });

  return routes;
}
