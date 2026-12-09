import type {
  BillingSource,
  ResolvedModel,
} from './types.js';

// Tier0 org M3 F3.1: optional org attribution carried through the report so
// the hub can answer "what did this position / department / task cost". Callers
// without org context omit it and the hub columns stay NULL.
export interface UsageDimensions {
  position_id?: string | undefined;
  department_id?: string | undefined;
  task_id?: string | undefined;
}

export interface UsageInput {
  project: string;
  feature: string;
  billingSource: BillingSource;
  model: ResolvedModel;
  usageDimensions?: UsageDimensions | undefined;
  inputTokens?: number | undefined;
  outputTokens?: number | undefined;
  cacheReadTokens?: number | undefined;
  reasoningTokens?: number | undefined;
  httpStatus: number;
  cached?: boolean | undefined;
  /** True when the kit rerouted the call to a fallback (budget governance,
   * FR6-2); lets the hub ledger attribute degraded spend. */
  degraded?: boolean | undefined;
}

// Fire-and-forget usage report. Never blocks or throws into the caller.
// `onError` is an optional observer: the swallow stays in place, but a failed
// report (HTTP non-2xx or network error) is no longer invisible.
export async function postUsage(
  hubUrl: string,
  token: string,
  fetchImpl: typeof fetch,
  input: UsageInput,
  onError?: (reason: string) => void,
): Promise<void> {
  const body = {
    project: input.project,
    feature: input.feature,
    billing_source: input.billingSource,
    // Historical bug: this fell back to the model name, which put 600+ rows
    // into `provider == model` and made per-vendor aggregation meaningless.
    // The hub now projects a real vendor slug; the dialect/model fallbacks
    // only cover hubs and env-resolved models that carry none.
    provider:
      input.model.provider ??
      input.model.adapter?.dialect ??
      input.model.model,
    model: input.model.model,
    assignment_id: input.model.assignmentId || null,
    input_tokens: input.inputTokens ?? 0,
    output_tokens: input.outputTokens ?? 0,
    cache_read_tokens: input.cacheReadTokens ?? 0,
    reasoning_tokens: input.reasoningTokens ?? null,
    http_status: input.httpStatus,
    cached: input.cached ?? false,
    degraded: input.degraded ?? false,
    // Only spread present values: the hub schema treats absent and null alike
    // (both mean "no org attribution") and .strict() rejects unknown keys.
    ...(input.usageDimensions?.position_id
      ? { position_id: input.usageDimensions.position_id }
      : {}),
    ...(input.usageDimensions?.department_id
      ? { department_id: input.usageDimensions.department_id }
      : {}),
    ...(input.usageDimensions?.task_id
      ? { task_id: input.usageDimensions.task_id }
      : {}),
    ts: new Date().toISOString(),
  };
  try {
    const response = await fetchImpl(`${hubUrl.replace(/\/+$/, '')}/pub/v1/usage`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    if (!response.ok) {
      onError?.(`usage report failed: HTTP ${response.status}`);
    }
  } catch (error) {
    // reporting must not affect the workflow; the observer (when present)
    // records the failure, it never rethrows into the caller.
    onError?.(error instanceof Error ? error.message : 'usage report network error');
  }
}

// Reports that have not settled yet. A short-lived process (one CLI run, one
// job) exits before the last POST finishes, and the row is lost with no trace:
// the hub sees a gap, and nothing in the caller's output explains it.
const inFlight = new Set<Promise<void>>();

// Schedule a report without awaiting it (returns the promise for callers
// that want to flush before shutdown). The promise is tracked so a caller can
// drain the queue instead of relying on the event loop staying alive.
export function reportUsageInBackground(
  hubUrl: string,
  token: string,
  fetchImpl: typeof fetch,
  input: UsageInput,
  onError?: (reason: string) => void,
): Promise<void> {
  const pending = postUsage(hubUrl, token, fetchImpl, input, onError).finally(() => {
    inFlight.delete(pending);
  });
  inFlight.add(pending);
  return pending;
}

// Resolve once every scheduled report has settled. Never rejects: individual
// failures are already surfaced through each report's `onError`.
//
// There is intentionally no retry: a report that failed on a network error or
// a 5xx is lost, because replaying it later would need a durable queue and a
// dedup key on the hub. Callers that care should log via `onError`.
export async function flushUsageReports(): Promise<void> {
  // Loop because a report can schedule another during the wait.
  while (inFlight.size > 0) {
    await Promise.allSettled([...inFlight]);
  }
}

/** Test hook: how many reports are still outstanding. */
export function pendingUsageReportCount(): number {
  return inFlight.size;
}
