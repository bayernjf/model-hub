import type { DatabaseSync } from 'node:sqlite';
import { Hono } from 'hono';
import { buildKeyRing } from './crypto/keyring.js';
import type { HubConfig } from './config.js';
import { ProviderRepository } from './repositories/providers.js';
import { ProviderKeyRepository } from './repositories/provider-keys.js';
import { ProjectRepository } from './repositories/projects.js';
import { ServiceCredentialRepository } from './repositories/service-credentials.js';
import { IdentityRepository } from './repositories/identity.js';
import { ModelRepository } from './repositories/models.js';
import { AssignmentRepository } from './repositories/assignments.js';
import { BillingPeriodRepository } from './repositories/billing-periods.js';
import { SlidingWindowRateLimiter } from './rate-limit.js';
import { RevisionService } from './revision.js';
import { PROJECTION_SCHEMA_VERSION, ProjectionService } from './projection.js';
import {
  BudgetAlertRepository,
  HealthCheckRepository,
  UsageRepository,
} from './repositories/reporting.js';
import { KnowledgeRepository } from './knowledge/repository.js';
import { KnowledgeService } from './knowledge/service.js';
import type { KnowledgePortsResolver } from './knowledge/service.js';
import { createKnowledgePortsResolver } from './knowledge/ports.js';
import { healthRoutes } from './routes/health.js';
import { metricsRoutes } from './routes/metrics.js';
import { providerRoutes } from './routes/admin/providers.js';
import { providerKeyRoutes } from './routes/admin/provider-keys.js';
import { projectRoutes } from './routes/admin/projects.js';
import { serviceCredentialRoutes } from './routes/admin/service-credentials.js';
import { modelRoutes } from './routes/admin/models.js';
import { assignmentRoutes } from './routes/admin/assignments.js';
import { adminHealthRoutes } from './routes/admin/health.js';
import { adminCostRoutes } from './routes/admin/costs.js';
import { adminBillingRoutes } from './routes/admin/billing.js';
import { adminKnowledgeRoutes } from './routes/admin/knowledge.js';
import { adminPortalRoutes } from './routes/admin/portal.js';
import { sessionRoutes } from './routes/admin/session.js';
import { adminIdentityRoutes } from './routes/admin/identity.js';
import { pubRoutes } from './routes/pub.js';
import { authRoutes } from './routes/auth.js';
import { knowledgeRoutes } from './routes/knowledge.js';

// Test seams: swap the production model-kit ports for fakes.
export interface AppOverrides {
  knowledgePorts?: KnowledgePortsResolver;
  // Fetch impl used for outbound budget alert webhooks (tests).
  budgetAlertFetch?: typeof fetch;
  // Fetch impl used for portal health probes (tests).
  portalFetch?: typeof fetch;
}

// Build the Hono app with the shared config and database connection. The
// factory (not a bound server) lets tests exercise app.request().
export function createApp(
  config: HubConfig,
  db: DatabaseSync,
  overrides: AppOverrides = {},
): Hono {
  const app = new Hono();

  const keyRing = buildKeyRing(config.masterKey);
  const providerRepo = new ProviderRepository(db, keyRing);
  const providerKeyRepo = new ProviderKeyRepository(db, keyRing);
  const projectRepo = new ProjectRepository(db);
  const serviceCredentialRepo = new ServiceCredentialRepository(db);
  const identityRepo = new IdentityRepository(db);
  const modelRepo = new ModelRepository(db);
  const assignmentRepo = new AssignmentRepository(db);
  // Connection tests: 20 per hour per IP.
  const testRateLimiter = new SlidingWindowRateLimiter(20, 3_600_000);
  const revision = new RevisionService(db);
  revision.ensureSchemaVersion(PROJECTION_SCHEMA_VERSION);
  const projection = new ProjectionService(
    providerRepo,
    modelRepo,
    assignmentRepo,
    providerKeyRepo,
  );
  const usageRepo = new UsageRepository(db);
  const billingPeriodRepo = new BillingPeriodRepository(db);
  const healthRepo = new HealthCheckRepository(db);
  const alertRepo = new BudgetAlertRepository(db);

  // Knowledge subdomain (M3): owner-scoped documents/chunks with embedding
  // through model-kit ports (faked via overrides in tests).
  const knowledgeRepo = new KnowledgeRepository(db);
  const knowledge = new KnowledgeService({
    repo: knowledgeRepo,
    ports: overrides.knowledgePorts ?? createKnowledgePortsResolver(config),
  });
  const knowledgeIngestLimiter = new SlidingWindowRateLimiter(30, 3_600_000);
  const knowledgeQueryLimiter = new SlidingWindowRateLimiter(120, 3_600_000);

  app.route('/', healthRoutes(db));
  app.route('/', metricsRoutes(db));
  app.route('/api/admin', sessionRoutes(config, db));
  app.route(
    '/api/admin/providers',
    providerRoutes(config, db, providerRepo, providerKeyRepo, revision),
  );
  app.route(
    '/api/admin/providers',
    providerKeyRoutes(config, db, providerRepo, providerKeyRepo, revision),
  );
  app.route('/api/admin/projects', projectRoutes(config, db, projectRepo));
  app.route(
    '/api/admin/projects/:projectId/service-credentials',
    serviceCredentialRoutes(config, db, projectRepo, serviceCredentialRepo),
  );
  app.route(
    '/api/admin',
    modelRoutes(
      config,
      db,
      modelRepo,
      providerRepo,
      testRateLimiter,
      revision,
    ),
  );
  app.route(
    '/api/admin/assignments',
    assignmentRoutes(config, db, assignmentRepo, revision),
  );
  app.route(
    '/api/admin',
    adminHealthRoutes(config, healthRepo, revision),
  );
  app.route('/api/admin', adminCostRoutes(config, usageRepo, {
    assignmentRepo,
    modelRepo,
    projectRepo,
  }));
  app.route('/api/admin', adminBillingRoutes(config, usageRepo, billingPeriodRepo));
  app.route(
    '/api/admin',
    adminIdentityRoutes(config, db, identityRepo, projectRepo),
  );
  app.route('/api/admin', adminPortalRoutes(config, overrides.portalFetch ?? fetch));
  app.route(
    '/api/admin',
    adminKnowledgeRoutes(config, projectRepo, knowledge),
  );
  app.route(
    '/',
    pubRoutes({
      projectRepo,
      modelRepo,
      assignmentRepo,
      usageRepo,
      healthRepo,
      alertRepo,
      budgetAlertConfig: {
        ...(config.budgetWebhookUrl ? { url: config.budgetWebhookUrl } : {}),
        ...(config.budgetWebhookSecret
          ? { secret: config.budgetWebhookSecret }
          : {}),
      },
      ...(overrides.budgetAlertFetch
        ? { budgetAlertFetch: overrides.budgetAlertFetch }
        : {}),
      projection,
      revision,
      providerKeyRepo,
      serviceCredentialRepo,
      ...(config.serviceIdentitySigningKey
        ? { serviceIdentitySigningKey: config.serviceIdentitySigningKey }
        : {}),
    }),
  );
  // Unified identity (docs/20-unified-identity.md). Mounted at '/' because
  // the endpoints live under both /pub/v1/auth/* (product-facing) and /auth/*
  // (browser-facing SSO redirect).
  app.route(
    '/',
    authRoutes({ config, db, identityRepo, projectRepo }),
  );
  // Project-facing knowledge API. Must live under /api so isBackendPath()
  // routes it into Hono: mounting at '/' produced /v1/knowledge/*, which the
  // server entry treats as a page and 302-redirects to login, while the
  // documented/loom-client path /api/v1/knowledge/* 404'd. The internal route
  // is '/v1/knowledge/*', so the /api prefix yields the documented contract.
  app.route(
    '/api',
    knowledgeRoutes({
      projectRepo,
      knowledge,
      ingestLimiter: knowledgeIngestLimiter,
      queryLimiter: knowledgeQueryLimiter,
    }),
  );

  app.notFound((c) => c.json({ error: { code: 'not_found' } }, 404));
  app.onError((err, c) => {
    console.error('unhandled error:', err);
    return c.json({ error: { code: 'server_error' } }, 500);
  });

  return app;
}
