// Central server configuration. All environment variables are parsed and
// validated here so the rest of the code reads a typed, fail-closed config.
import { deriveSessionKey } from './crypto/keyring.js';

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

export type AdminRole = 'owner' | 'operator';

export interface HubConfig {
  /** Master key for envelope encryption (W1-3 derives the AES key). */
  masterKey: string;
  /** HKDF subkey (info="sess") used to sign session tokens; independent of
   * the data-encryption key derived from masterKey. */
  sessionKey: string;
  /** Owner (full-access) console username. */
  ownerUsername: string;
  /** Owner console password. */
  adminPassword: string;
  /** Operator (read-only) console username. */
  operatorUsername: string;
  /** Operator password; unset means the operator account is disabled. */
  operatorPassword?: string;
  /** TCP port the HTTP server binds. */
  port: number;
  /** Interface the HTTP server binds. Defaults to all interfaces so the
   * container's published port keeps working; set HUB_HOST=127.0.0.1 for a
   * bare-metal install behind a same-host reverse proxy. */
  host: string;
  /** Directory for the SQLite database, cached projections, and key material. */
  dataDir: string;
  /** Disable admin auth for local development only (never on a shared host). */
  devNoAuth: boolean;
  /** Hub base URL the knowledge subdomain pulls its catalog from (usually
   * this hub itself over loopback). */
  knowledgeHubUrl: string;
  /** Project token the knowledge subdomain consumes aliases with. Unset
   * means the knowledge ingest/query endpoints stay disabled. */
  knowledgeProjectToken?: string;
  /** Embedding alias used for document and query vectors. */
  knowledgeEmbedAlias: string;
  /** Text alias used to rerank vector hits; unset skips reranking. */
  knowledgeRerankAlias?: string;
  /** Text alias used to synthesize grounded answers; unset returns
   * citations only. */
  knowledgeAnswerAlias?: string;
  /** Timeout for embedding/rerank/answer model calls in milliseconds. */
  knowledgeLlmTimeoutMs: number;
  /** Webhook URL that receives budget watermark alerts (80%/100% of an
   * assignment's daily budget). Unset disables budget alerting entirely. */
  budgetWebhookUrl?: string;
  /** HMAC-SHA256 secret used to sign the budget alert webhook body
   * (x-hub-signature header). Optional; strongly recommended whenever the
   * URL is set. */
  budgetWebhookSecret?: string;
  /** Symmetric HS256 key used to sign service-identity JWTs. Unset means
   * service-credential issuance and pull endpoints return 503. */
  serviceIdentitySigningKey?: string;
  /** Symmetric HS256 key used to sign *user* access tokens. Deliberately a
   * different variable from SERVICE_IDENTITY_SIGNING_KEY: a person and a
   * service have different trust levels, so a leaked user key must not be able
   * to mint a service credential. Unset means the auth endpoints return 503. */
  userIdentitySigningKey?: string;
}

const DEFAULT_PORT = 8791;
const DEFAULT_HOST = '0.0.0.0';
const DEFAULT_DATA_DIR = './data';
const DEFAULT_KNOWLEDGE_LLM_TIMEOUT_MS = 15_000;

function parsePort(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new ConfigError(`invalid HUB_PORT: ${raw}`);
  }
  return port;
}

function parseKnowledgeLlmTimeout(raw: string | undefined): number {
  if (raw === undefined || raw === '') return DEFAULT_KNOWLEDGE_LLM_TIMEOUT_MS;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 100 || value > 60_000) {
    throw new ConfigError(`invalid KNOWLEDGE_LLM_TIMEOUT_MS: ${raw}`);
  }
  return value;
}

function parseHost(raw: string | undefined): string {
  if (raw === undefined || raw === '') return DEFAULT_HOST;
  // Accept IPv4, bare IPv6 (::1), bracketed IPv6 ([::1]) and hostnames; reject
  // anything that looks like a URL/scheme so a typo cannot silently bind wrong.
  if (/^[A-Za-z0-9.:[\]-]+$/.test(raw)) return raw;
  throw new ConfigError(`invalid HUB_HOST: ${raw}`);
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
): HubConfig {
  const devNoAuth = env.HUB_DEV_NO_AUTH === '1';
  const masterKey = env.HUB_MASTER_KEY ?? '';
  const adminPassword = env.HUB_ADMIN_PASSWORD ?? '';
  const ownerUsername = env.HUB_OWNER_USERNAME || 'owner';
  const operatorUsername = env.HUB_OPERATOR_USERNAME || 'operator';
  const operatorPassword = env.HUB_OPERATOR_PASSWORD || undefined;

  // HUB_DEV_NO_AUTH is a local-development switch, never a production one.
  // The production topology puts a same-host Caddy in front, so every socket
  // peer is loopback and isLoopbackPeer() can no longer tell external traffic
  // apart — the flag would hand a synthetic owner session to the whole
  // network. Refuse to boot instead of silently downgrading.
  if (devNoAuth && env.NODE_ENV === 'production') {
    throw new ConfigError(
      'HUB_DEV_NO_AUTH=1 is forbidden with NODE_ENV=production: behind the ' +
        'production reverse proxy every socket peer is loopback, so the dev ' +
        'switch would grant an owner session to all external traffic. ' +
        'Fix: unset HUB_DEV_NO_AUTH (or set it to 0). For local development, ' +
        'keep the switch but do not set NODE_ENV=production.',
    );
  }

  // Second line of defense: the dev switch must never coexist with live
  // secrets. That combination means a production environment leaked into a
  // dev-shaped invocation (e.g. bare `node dist/server.js` with the real
  // secrets exported but NODE_ENV unset) — exactly the residual path where
  // a same-host reverse proxy makes every socket peer loopback. Empty
  // strings count as unset, matching the length checks below.
  if (devNoAuth && (masterKey.length > 0 || adminPassword.length > 0)) {
    throw new ConfigError(
      'HUB_DEV_NO_AUTH=1 refuses to boot while HUB_MASTER_KEY or ' +
        'HUB_ADMIN_PASSWORD is set: the dev switch must never run with live ' +
        'secrets. Fix: unset HUB_DEV_NO_AUTH to run with real auth, or unset ' +
        'the two secrets for pure local development.',
    );
  }

  // Fail closed: the server must not start without secrets unless the
  // explicit local-development switch is set.
  if (!devNoAuth) {
    if (masterKey.length < 16) {
      throw new ConfigError(
        'HUB_MASTER_KEY is required (use a long random value, >= 16 chars)',
      );
    }
    if (adminPassword.length < 12) {
      throw new ConfigError(
        'HUB_ADMIN_PASSWORD is required (use a strong value, >= 12 chars)',
      );
    }
  }

  const port = parsePort(env.HUB_PORT);
  const host = parseHost(env.HUB_HOST);
  const dataDir = env.HUB_DATA_DIR || DEFAULT_DATA_DIR;
  const serviceIdentitySigningKey = env.SERVICE_IDENTITY_SIGNING_KEY?.trim();
  if (serviceIdentitySigningKey && serviceIdentitySigningKey.length < 32) {
    throw new ConfigError(
      'SERVICE_IDENTITY_SIGNING_KEY must be >= 32 chars (use a long random value)',
    );
  }
  const userIdentitySigningKey = env.USER_IDENTITY_SIGNING_KEY?.trim();
  if (userIdentitySigningKey && userIdentitySigningKey.length < 32) {
    throw new ConfigError(
      'USER_IDENTITY_SIGNING_KEY must be >= 32 chars (use a long random value)',
    );
  }

  return {
    masterKey,
    sessionKey: deriveSessionKey(masterKey),
    ownerUsername,
    adminPassword,
    operatorUsername,
    ...(operatorPassword ? { operatorPassword } : {}),
    port,
    host,
    dataDir,
    devNoAuth,
    knowledgeHubUrl:
      env.KNOWLEDGE_HUB_URL || `http://127.0.0.1:${port}`,
    ...(env.KNOWLEDGE_PROJECT_TOKEN
      ? { knowledgeProjectToken: env.KNOWLEDGE_PROJECT_TOKEN }
      : {}),
    knowledgeEmbedAlias: env.KNOWLEDGE_EMBED_ALIAS || 'embed',
    ...(env.KNOWLEDGE_RERANK_ALIAS
      ? { knowledgeRerankAlias: env.KNOWLEDGE_RERANK_ALIAS }
      : {}),
    ...(env.KNOWLEDGE_ANSWER_ALIAS
      ? { knowledgeAnswerAlias: env.KNOWLEDGE_ANSWER_ALIAS }
      : {}),
    knowledgeLlmTimeoutMs: parseKnowledgeLlmTimeout(
      env.KNOWLEDGE_LLM_TIMEOUT_MS,
    ),
    ...(env.HUB_BUDGET_WEBHOOK_URL
      ? { budgetWebhookUrl: env.HUB_BUDGET_WEBHOOK_URL }
      : {}),
    ...(env.HUB_BUDGET_WEBHOOK_SECRET
      ? { budgetWebhookSecret: env.HUB_BUDGET_WEBHOOK_SECRET }
      : {}),
    ...(serviceIdentitySigningKey ? { serviceIdentitySigningKey } : {}),
    ...(userIdentitySigningKey ? { userIdentitySigningKey } : {}),
  };
}
