import { describe, expect, it } from 'vitest';
import { login, makeTestApp } from './helpers.js';

const validProject = { slug: 'zeus', display_name: 'Zeus' };

function jsonHeaders(cookie: string, extra: Record<string, string> = {}) {
  return { 'Content-Type': 'application/json', Cookie: cookie, ...extra };
}

async function createProject(
  app: ReturnType<typeof makeTestApp>['app'],
  cookie: string,
  project: { slug: string; display_name: string } = validProject,
): Promise<string> {
  const res = await app.request('/api/admin/projects', {
    method: 'POST',
    headers: jsonHeaders(cookie),
    body: JSON.stringify(project),
  });
  const body = (await res.json()) as { project: { id: string } };
  return body.project.id;
}

describe('projects CRUD', () => {
  it('requires authentication', async () => {
    const { app } = makeTestApp();
    expect((await app.request('/api/admin/projects')).status).toBe(401);
  });

  it('creates a project', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    const res = await app.request('/api/admin/projects', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify(validProject),
    });

    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      project: { slug: string; display_name: string; enabled: boolean };
    };
    expect(body.project.slug).toBe('zeus');
    expect(body.project.enabled).toBe(true);
  });

  it('rejects a duplicate slug with 409', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    await createProject(app, cookie);

    const res = await app.request('/api/admin/projects', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify(validProject),
    });
    expect(res.status).toBe(409);
  });

  it('rejects an invalid slug', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    const res = await app.request('/api/admin/projects', {
      method: 'POST',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ slug: 'Bad Slug!', display_name: 'X' }),
    });
    expect(res.status).toBe(400);
  });

  it('updates a project', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    const id = await createProject(app, cookie);

    const res = await app.request(`/api/admin/projects/${id}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ display_name: 'Zeus Renamed' }),
    });
    const body = (await res.json()) as {
      project: { display_name: string };
    };
    expect(body.project.display_name).toBe('Zeus Renamed');
  });

  it('registers SSO callback URIs and reports them back', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    const id = await createProject(app, cookie);

    const res = await app.request(`/api/admin/projects/${id}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({
        allowed_redirect_uris: [
          'http://127.0.0.1:*/auth/model-hub/callback',
          'https://zeus.example.com/auth/callback',
          'https://zeus.example.com/auth/callback',
        ],
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      project: { allowed_redirect_uris: string[] };
    };
    // Duplicates collapse; order is preserved so the list stays readable.
    expect(body.project.allowed_redirect_uris).toEqual([
      'http://127.0.0.1:*/auth/model-hub/callback',
      'https://zeus.example.com/auth/callback',
    ]);

    const listed = await app.request('/api/admin/projects', {
      headers: jsonHeaders(cookie),
    });
    const listBody = (await listed.json()) as {
      projects: { slug: string; allowed_redirect_uris: string[] }[];
    };
    expect(listBody.projects[0]?.allowed_redirect_uris).toHaveLength(2);
  });

  it('rejects callback URIs that could leak a code off-host', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    const id = await createProject(app, cookie);

    const attempts = [
      'http://evil.example.com/callback',
      'https://evil.example.com/callback#frag',
      'http://127.0.0.1:9000/callback', // not a wildcard-port pattern, still fine alone
    ];
    for (const uri of attempts.slice(0, 2)) {
      const res = await app.request(`/api/admin/projects/${id}`, {
        method: 'PATCH',
        headers: jsonHeaders(cookie),
        body: JSON.stringify({ allowed_redirect_uris: [uri] }),
      });
      expect(res.status, uri).toBe(400);
    }

    const wildcardOnRemoteHost = await app.request(
      `/api/admin/projects/${id}`,
      {
        method: 'PATCH',
        headers: jsonHeaders(cookie),
        body: JSON.stringify({
          allowed_redirect_uris: ['https://evil.example.com:*/callback'],
        }),
      },
    );
    expect(wildcardOnRemoteHost.status).toBe(400);
  });

  it('clears every callback URI when given an empty list', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    const id = await createProject(app, cookie);

    await app.request(`/api/admin/projects/${id}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({
        allowed_redirect_uris: ['https://zeus.example.com/auth/callback'],
      }),
    });
    const res = await app.request(`/api/admin/projects/${id}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ allowed_redirect_uris: [] }),
    });
    const body = (await res.json()) as {
      project: { allowed_redirect_uris: string[] };
    };
    expect(body.project.allowed_redirect_uris).toEqual([]);
  });

  it('deletes a project', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    const id = await createProject(app, cookie);

    const res = await app.request(`/api/admin/projects/${id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(200);
  });

  it('refuses to delete a project that still has tokens', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    const id = await createProject(app, cookie);
    await app.request(`/api/admin/projects/${id}/rotate-token`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });

    const res = await app.request(`/api/admin/projects/${id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe('conflict');
    expect(body.error.message).toContain('tokens');

    // The project survives the refused delete.
    const get = await app.request(`/api/admin/projects/${id}`, {
      headers: { Cookie: cookie },
    });
    expect(get.status).toBe(200);
  });

  it('refuses to delete a project with usage history, then purges it', async () => {
    const { app, db } = makeTestApp();
    const cookie = await login(app);
    const id = await createProject(app, cookie);
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO usage_events
         (id, project_id, feature, billing_source, provider, model,
          input_tokens, output_tokens, cache_read_tokens, http_status,
          cached, ts, created_at)
       VALUES ('use_usage_delete', ?, 'test', 'builtin', 'ark', 'm',
               1, 0, 0, 200, 0, ?, ?)`,
    ).run(id, now, now);

    const refused = await app.request(`/api/admin/projects/${id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(refused.status).toBe(409);
    const body = (await refused.json()) as {
      error: { code: string; message: string };
    };
    expect(body.error.code).toBe('conflict');
    expect(body.error.message).toContain('usage events');
    expect(body.error.message).toContain('/usage');

    const purge = await app.request(`/api/admin/projects/${id}/usage`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(purge.status).toBe(200);
    const purged = (await purge.json()) as { deleted: number };
    expect(purged.deleted).toBe(1);

    const deleted = await app.request(`/api/admin/projects/${id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(deleted.status).toBe(200);
    const count = db
      .prepare('SELECT COUNT(*) AS c FROM usage_events WHERE project_id = ?')
      .get(id) as { c: number };
    expect(count.c).toBe(0);
  });

  it('removes project-scoped product access and service credentials', async () => {
    const { app, db } = makeTestApp();
    const cookie = await login(app);
    const id = await createProject(app, cookie);
    const orgId = (
      db.prepare('SELECT org_id FROM projects WHERE id = ?').get(id) as {
        org_id: string;
      }
    ).org_id;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO product_access
         (id, org_id, project_id, enabled, created_at)
       VALUES ('pac_project_delete', ?, ?, 1, ?)`,
    ).run(orgId, id, now);
    db.prepare(
      `INSERT INTO service_credentials
         (id, project_id, audience, scopes, enabled, created_at, updated_at)
       VALUES ('svc_project_delete', ?, 'zeus', '[]', 1, ?, ?)`,
    ).run(id, now, now);

    const del = await app.request(`/api/admin/projects/${id}`, {
      method: 'DELETE',
      headers: { Cookie: cookie },
    });
    expect(del.status).toBe(200);

    const access = db
      .prepare('SELECT COUNT(*) AS c FROM product_access WHERE project_id = ?')
      .get(id) as { c: number };
    const credentials = db
      .prepare(
        'SELECT COUNT(*) AS c FROM service_credentials WHERE project_id = ?',
      )
      .get(id) as { c: number };
    expect(access.c).toBe(0);
    expect(credentials.c).toBe(0);
  });
});

describe('project tokens', () => {
  it('mints a token shown once and stores only its hash', async () => {
    const { app, db } = makeTestApp();
    const cookie = await login(app);
    const id = await createProject(app, cookie);

    const res = await app.request(`/api/admin/projects/${id}/rotate-token`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    const body = (await res.json()) as {
      token: string;
      token_view: { token_hint: string; enabled: boolean };
    };

    expect(body.token).toMatch(/^mh_[0-9a-f]{64}$/);
    expect(body.token_view.enabled).toBe(true);
    expect(body.token_view.token_hint).toMatch(/^\*\*\*\*/);

    // The plaintext token never appears in later responses or the database.
    const get = await app.request(`/api/admin/projects/${id}`, {
      headers: { Cookie: cookie },
    });
    expect(await get.text()).not.toContain(body.token);

    const stored = db.prepare('SELECT token_hash FROM tokens').all() as Array<{
      token_hash: string;
    }>;
    expect(stored[0]?.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(stored)).not.toContain(body.token);
  });

  it('keeps multiple enabled tokens during rotation', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    const id = await createProject(app, cookie);

    await app.request(`/api/admin/projects/${id}/rotate-token`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });
    await app.request(`/api/admin/projects/${id}/rotate-token`, {
      method: 'POST',
      headers: { Cookie: cookie },
    });

    const get = await app.request(`/api/admin/projects/${id}`, {
      headers: { Cookie: cookie },
    });
    const detail = (await get.json()) as {
      project: { tokens: Array<{ enabled: boolean }> };
    };
    expect(detail.project.tokens).toHaveLength(2);
    expect(detail.project.tokens.every((t) => t.enabled)).toBe(true);
  });

  it('disables a token', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    const id = await createProject(app, cookie);
    const minted = await (
      await app.request(`/api/admin/projects/${id}/rotate-token`, {
        method: 'POST',
        headers: { Cookie: cookie },
      })
    ).json() as { token_view: { id: string } };

    const res = await app.request(`/api/admin/projects/tokens/${minted.token_view.id}`, {
      method: 'PATCH',
      headers: jsonHeaders(cookie),
      body: JSON.stringify({ enabled: false }),
    });
    expect(res.status).toBe(200);
  });

  it('deletes a token outright', async () => {
    const { app } = makeTestApp();
    const cookie = await login(app);
    const id = await createProject(app, cookie);
    const minted = (await (
      await app.request(`/api/admin/projects/${id}/rotate-token`, {
        method: 'POST',
        headers: { Cookie: cookie },
      })
    ).json()) as { token_view: { id: string } };

    const del = await app.request(
      `/api/admin/projects/tokens/${minted.token_view.id}`,
      { method: 'DELETE', headers: { Cookie: cookie } },
    );
    expect(del.status).toBe(200);

    const get = await app.request(`/api/admin/projects/${id}`, {
      headers: { Cookie: cookie },
    });
    const detail = (await get.json()) as {
      project: { tokens: unknown[] };
    };
    expect(detail.project.tokens).toHaveLength(0);

    const again = await app.request(
      `/api/admin/projects/tokens/${minted.token_view.id}`,
      { method: 'DELETE', headers: { Cookie: cookie } },
    );
    expect(again.status).toBe(404);
  });
});

describe('operator read-only access', () => {
  it('lets operator read but returns 403 on writes', async () => {
    const { app } = makeTestApp();
    const operatorCookie = await login(
      app,
      'operator',
      'operator-password-123',
    );

    const read = await app.request('/api/admin/projects', {
      headers: { Cookie: operatorCookie },
    });
    expect(read.status).toBe(200);

    const write = await app.request('/api/admin/projects', {
      method: 'POST',
      headers: jsonHeaders(operatorCookie),
      body: JSON.stringify({ slug: 'atlas', display_name: 'Atlas' }),
    });
    expect(write.status).toBe(403);
  });
});
