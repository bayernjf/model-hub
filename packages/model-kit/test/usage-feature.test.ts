// `feature` is the hub's low-cardinality surface label, validated against a
// closed enum. A model alias is neither low-cardinality nor enum-bound, yet the
// kit once sent the alias as `feature` on every report: any project with an
// alias outside the enum had its whole ledger rejected by the hub — and, with
// no `onUsageReportError` observer configured, silently.
//
// The `noul` alias is deliberately used here: zeus relies on it and it is not
// one of the hub's USAGE_FEATURES, so a regression shows up immediately.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { flushUsageReports, initModelKit } from '../src/index.js';
import type { CatalogResponse } from '../src/types.js';

const fixturePath = fileURLToPath(
  new URL('../../../contracts/fixtures/models-response.example.json', import.meta.url),
);
const catalog = JSON.parse(readFileSync(fixturePath, 'utf8')) as CatalogResponse;

interface Captured {
  url: string;
  body: Record<string, unknown> | null;
}

/** Catalog + one chat reply + a capturing usage endpoint. */
function fakeHub(captured: Captured[]): typeof fetch {
  return (async (input, init) => {
    const url = String(input);
    const raw = typeof init?.body === 'string' ? init.body : null;
    captured.push({ url, body: raw ? (JSON.parse(raw) as Record<string, unknown>) : null });
    if (url.endsWith('/pub/v1/models')) {
      return new Response(JSON.stringify(catalog), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }
    if (url.endsWith('/pub/v1/usage')) {
      return new Response(JSON.stringify({ ok: true }), { status: 202 });
    }
    return new Response(
      JSON.stringify({
        choices: [{ finish_reason: 'stop', message: { content: 'ok' } }],
        usage: { prompt_tokens: 11, completion_tokens: 4 },
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  }) as typeof fetch;
}

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'model-kit-feature-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

async function chatOnce(options: { feature?: string } = {}): Promise<Captured[]> {
  const captured: Captured[] = [];
  const kit = await initModelKit({
    token: 'tok',
    hubUrl: 'https://hub.local',
    cachePath: join(dir, 'cache.json'),
    fetch: fakeHub(captured),
    ...(options.feature !== undefined ? { feature: options.feature } : {}),
  });
  await kit.chat('noul', [{ role: 'user', content: 'hi' }]);
  // Drain the in-flight set: the report is fire-and-forget by contract.
  await flushUsageReports();
  kit.stop();
  return captured.filter((entry) => entry.url.endsWith('/pub/v1/usage'));
}

describe('usage report feature is a surface label, not the model alias', () => {
  it('sends the modality when the product names no surface', async () => {
    const usage = await chatOnce();
    expect(usage).toHaveLength(1);
    expect(usage[0]?.body?.feature).toBe('chat');
    // The alias still identifies the model, through its own field.
    expect(usage[0]?.body?.model).toBe('ark-code-latest');
  });

  it('honors a product-declared surface', async () => {
    const usage = await chatOnce({ feature: 'resume_polish' });
    expect(usage[0]?.body?.feature).toBe('resume_polish');
  });

  it('never puts the alias in the feature field', async () => {
    const usage = await chatOnce();
    expect(usage[0]?.body?.feature).not.toBe('noul');
  });
});
