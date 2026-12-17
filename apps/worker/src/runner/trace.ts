/**
 * W3C trace context for jobs (docs/02-ARSITEKTUR.md, "Observability"). A job stores the
 * `traceparent` of whoever created it in `jobs.trace_parent`; the job runs as a child span of
 * that trace and hands a new child `traceparent` to the jobs it creates, so one trace connects a
 * request in the web app to the transaction on chain. Phase 7 attaches OpenTelemetry spans to the
 * same identifiers.
 */
import { randomBytes } from 'node:crypto';

const TRACEPARENT = /^[0-9a-f]{2}-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/;
const ALL_ZEROS = /^0+$/;
const SAMPLED = '01';

export interface TraceContext {
  traceId: string;
  spanId: string;
  flags: string;
}

/** Parses a `traceparent` header; anything malformed counts as no parent at all. */
export function parseTraceParent(value: string | null | undefined): TraceContext | undefined {
  if (value === null || value === undefined || !TRACEPARENT.test(value)) return undefined;
  // Fixed offsets of `version-traceid-spanid-flags`, now that the layout is known to be right.
  const version = value.slice(0, 2);
  const traceId = value.slice(3, 35);
  const spanId = value.slice(36, 52);
  const flags = value.slice(53, 55);
  if (version === 'ff' || ALL_ZEROS.test(traceId) || ALL_ZEROS.test(spanId)) return undefined;
  return { traceId, spanId, flags };
}

export function formatTraceParent(context: TraceContext): string {
  return `00-${context.traceId}-${context.spanId}-${context.flags}`;
}

function randomId(bytes: number): string {
  for (;;) {
    const id = randomBytes(bytes).toString('hex');
    if (!ALL_ZEROS.test(id)) return id;
  }
}

/** Starts a new trace, for work that no request caused (the indexer, scheduled jobs). */
export function newTraceParent(): string {
  return formatTraceParent({ traceId: randomId(16), spanId: randomId(8), flags: SAMPLED });
}

/**
 * The span of a job: a child of `parent` with a fresh span id, or the root of a new trace when
 * the job has no valid parent.
 */
export function childTrace(parent: string | null | undefined): TraceContext {
  const context = parseTraceParent(parent);
  return context === undefined
    ? { traceId: randomId(16), spanId: randomId(8), flags: SAMPLED }
    : { traceId: context.traceId, spanId: randomId(8), flags: context.flags };
}
