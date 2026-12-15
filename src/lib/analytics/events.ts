import { createHash } from "node:crypto";
import { redis } from "@/lib/kv";
import { logOpsEventSoon } from "@/lib/ops-events";
import {
  classifyPlacement,
  getAnalyticsEnvironment,
  getPlacementByAttributionToken,
  hashSessionId,
  isCalendlyAttributionToken,
  normalizeUrgency,
  persistSessionPlacement,
  resolveSessionPlacement,
  type AnalyticsPlacement,
  type AnalyticsReadUrgency,
} from "@/lib/analytics/placement";

export const ANALYTICS_METRICS = [
  "chat_started",
  "enquiry_referred",
  "payment_completed",
  "appointment_booked",
] as const;

export type AnalyticsMetric = (typeof ANALYTICS_METRICS)[number];

export interface StoredEventMeta {
  p: AnalyticsPlacement;
  u?: AnalyticsReadUrgency;
}

// Atomic insert: ZADD NX preserves the first timestamp across retries and
// concurrent requests, and HSET writes enum-only metadata only on first insert.
const RECORD_EVENT_LUA = `
local added = redis.call('ZADD', KEYS[1], 'NX', ARGV[1], ARGV[2])
if added == 1 then
  redis.call('HSET', KEYS[2], ARGV[2], ARGV[3])
end
return added
`;

export function analyticsSetKey(
  metric: AnalyticsMetric,
  env: string = getAnalyticsEnvironment(),
): string {
  // Preserve PR #118's production key for chat_started so pre-deploy counts
  // stay continuous and readable without migration.
  if (metric === "chat_started") {
    return `analytics:chat-starts:${env}`;
  }
  return `analytics:v1:${env}:${metric}`;
}

export function analyticsMetaKey(
  metric: AnalyticsMetric,
  env: string = getAnalyticsEnvironment(),
): string {
  return `${analyticsSetKey(metric, env)}:meta`;
}

export function hashDedupeKey(rawKey: string): string {
  return createHash("sha256").update(rawKey).digest("hex");
}

async function recordAtomicMetricEvent(params: {
  metric: AnalyticsMetric;
  dedupeHash: string;
  meta: StoredEventMeta;
  timestampMs?: number;
  env?: string;
}): Promise<boolean> {
  const env = params.env ?? getAnalyticsEnvironment();
  const timestampMs = params.timestampMs ?? Date.now();
  const zsetKey = analyticsSetKey(params.metric, env);
  const metaKey = analyticsMetaKey(params.metric, env);
  const serializedMeta = JSON.stringify(params.meta);

  try {
    const added = await redis.eval<string[], number>(
      RECORD_EVENT_LUA,
      [zsetKey, metaKey],
      [String(timestampMs), params.dedupeHash, serializedMeta],
    );
    return Number(added) === 1;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[analytics] ${params.metric} write failed`, {
      event: "analytics_write_failed",
      metric: params.metric,
      env,
      error: message,
    });
    logOpsEventSoon({
      severity: "warning",
      event: "analytics_write_failed",
      area: "analytics",
      message: `Failed to persist ${params.metric}: ${message}`,
      metadata: { metric: params.metric, env },
    });
    return false;
  }
}

export async function recordChatStartedEvent(params: {
  sessionId: string;
  leadSourceUrl?: string | null;
  timestampMs?: number;
}): Promise<boolean> {
  if (!params.sessionId) return false;
  const env = getAnalyticsEnvironment();
  const placement = classifyPlacement(params.leadSourceUrl);
  if (placement !== "unknown") {
    await persistSessionPlacement(params.sessionId, placement, env);
  }
  return recordAtomicMetricEvent({
    metric: "chat_started",
    dedupeHash: hashSessionId(params.sessionId),
    meta: { p: placement },
    timestampMs: params.timestampMs,
    env,
  });
}

export async function recordEnquiryReferredEvent(params: {
  sessionId: string;
  urgency: string | null | undefined;
  leadSourceUrl?: string | null;
  timestampMs?: number;
}): Promise<boolean> {
  if (!params.sessionId) return false;
  const env = getAnalyticsEnvironment();
  const placement = await resolveSessionPlacement(
    params.sessionId,
    params.leadSourceUrl,
    env,
  );
  if (placement !== "unknown") {
    await persistSessionPlacement(params.sessionId, placement, env);
  }
  return recordAtomicMetricEvent({
    metric: "enquiry_referred",
    dedupeHash: hashSessionId(params.sessionId),
    meta: { p: placement, u: normalizeUrgency(params.urgency) },
    timestampMs: params.timestampMs,
    env,
  });
}

export async function recordPaymentCompletedEvent(params: {
  sessionId: string;
  urgency?: string | null;
  leadSourceUrl?: string | null;
  timestampMs?: number;
}): Promise<boolean> {
  if (!params.sessionId) return false;
  const env = getAnalyticsEnvironment();
  const placement = await resolveSessionPlacement(
    params.sessionId,
    params.leadSourceUrl,
    env,
  );
  return recordAtomicMetricEvent({
    metric: "payment_completed",
    dedupeHash: hashSessionId(params.sessionId),
    meta: { p: placement, u: normalizeUrgency(params.urgency) },
    timestampMs: params.timestampMs,
    env,
  });
}

export async function recordAppointmentBookedEvent(params: {
  inviteeUri: string;
  utmContent?: string | null;
  timestampMs?: number;
}): Promise<boolean> {
  const inviteeUri = params.inviteeUri.trim();
  if (!inviteeUri) return false;

  const env = getAnalyticsEnvironment();
  const utmContent = params.utmContent?.trim() || null;

  let placement: AnalyticsPlacement = "unknown";
  if (utmContent) {
    if (isCalendlyAttributionToken(utmContent)) {
      placement =
        (await getPlacementByAttributionToken(utmContent, env)) ?? "unknown";
    } else {
      placement = await resolveSessionPlacement(utmContent, null, env);
    }
  }

  return recordAtomicMetricEvent({
    metric: "appointment_booked",
    dedupeHash: hashDedupeKey(inviteeUri),
    meta: { p: placement },
    timestampMs: params.timestampMs,
    env,
  });
}
