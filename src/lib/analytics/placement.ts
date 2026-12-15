import { createHash } from "node:crypto";
import { redis } from "@/lib/kv";
import { getLeadSourceUrl } from "@/lib/lead-source";

export const ANALYTICS_PLACEMENTS = [
  "criminal_defence",
  "main_site_criminal",
  "main_site_other",
  "other",
  "unknown",
] as const;

export type AnalyticsPlacement = (typeof ANALYTICS_PLACEMENTS)[number];

export const ANALYTICS_READ_PLACEMENTS = [
  ...ANALYTICS_PLACEMENTS,
  "legacy_unsplit",
] as const;

export type AnalyticsReadPlacement = (typeof ANALYTICS_READ_PLACEMENTS)[number];

export const ANALYTICS_URGENCIES = ["urgent", "non_urgent"] as const;
export type AnalyticsUrgency = (typeof ANALYTICS_URGENCIES)[number];

export const ANALYTICS_READ_URGENCIES = [
  ...ANALYTICS_URGENCIES,
  "unknown",
] as const;
export type AnalyticsReadUrgency = (typeof ANALYTICS_READ_URGENCIES)[number];

const PLACEMENT_SET = new Set<string>(ANALYTICS_PLACEMENTS);
const SESSION_PLACEMENT_TTL_SECONDS = 30 * 24 * 60 * 60;
const ATTR_TOKEN_PREFIX = "attr_";
const ATTR_TOKEN_PATTERN = /^attr_[0-9a-f]{32}$/;

export function getAnalyticsEnvironment(): string {
  const env = process.env.VERCEL_ENV?.trim();
  return env ? env : "development";
}

export function isAnalyticsPlacement(
  value: unknown,
): value is AnalyticsPlacement {
  return typeof value === "string" && PLACEMENT_SET.has(value);
}

export function normalizeUrgency(
  urgency: string | null | undefined,
): AnalyticsReadUrgency {
  if (urgency === "urgent") return "urgent";
  if (urgency === "non-urgent" || urgency === "non_urgent") return "non_urgent";
  return "unknown";
}

export function classifyPlacement(
  leadSourceUrl: string | null | undefined,
): AnalyticsPlacement {
  if (typeof leadSourceUrl !== "string") return "unknown";
  const trimmed = leadSourceUrl.trim();
  if (!trimmed) return "unknown";

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return "unknown";
  }

  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return "unknown";
  }

  const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
  if (host === "aquariuscriminaldefence.com.au") {
    return "criminal_defence";
  }

  if (host === "aquariuslawyers.com.au") {
    const pathname = parsed.pathname.toLowerCase();
    if (
      pathname === "/our-services/criminal-law-service" ||
      pathname.startsWith("/our-services/criminal-law-service/")
    ) {
      return "main_site_criminal";
    }
    return "main_site_other";
  }

  return "other";
}

export function hashSessionId(sessionId: string): string {
  return createHash("sha256").update(sessionId).digest("hex");
}

// Purpose-scoped opaque attribution token for Calendly URLs so raw session IDs
// are never exposed in outbound booking links or webhook query parameters.
export function createCalendlyAttributionToken(sessionId: string): string {
  const digest = createHash("sha256")
    .update(`calendly-placement-v1:${sessionId}`)
    .digest("hex")
    .slice(0, 32);
  return `${ATTR_TOKEN_PREFIX}${digest}`;
}

export function isCalendlyAttributionToken(
  value: string | null | undefined,
): value is string {
  return typeof value === "string" && ATTR_TOKEN_PATTERN.test(value);
}

export function sessionPlacementKey(
  sessionId: string,
  env: string = getAnalyticsEnvironment(),
): string {
  return `analytics:v1:${env}:session-placement:${hashSessionId(sessionId)}`;
}

export function attributionPlacementKey(
  token: string,
  env: string = getAnalyticsEnvironment(),
): string {
  return `analytics:v1:${env}:attr-placement:${token}`;
}

export async function persistSessionPlacement(
  sessionId: string,
  placement: AnalyticsPlacement,
  env: string = getAnalyticsEnvironment(),
): Promise<void> {
  if (!sessionId || placement === "unknown") return;

  const attrToken = createCalendlyAttributionToken(sessionId);
  try {
    // NX preserves the first known placement for a session across retries and races.
    await Promise.all([
      redis.set(sessionPlacementKey(sessionId, env), placement, {
        nx: true,
        ex: SESSION_PLACEMENT_TTL_SECONDS,
      }),
      redis.set(attributionPlacementKey(attrToken, env), placement, {
        nx: true,
        ex: SESSION_PLACEMENT_TTL_SECONDS,
      }),
    ]);
  } catch (error) {
    console.warn("[analytics] session placement persist failed", {
      event: "analytics_placement_persist_failed",
      env,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export async function getSessionPlacement(
  sessionId: string,
  env: string = getAnalyticsEnvironment(),
): Promise<AnalyticsPlacement | null> {
  if (!sessionId) return null;
  try {
    const value = await redis.get<string>(sessionPlacementKey(sessionId, env));
    return isAnalyticsPlacement(value) ? value : null;
  } catch (error) {
    console.warn("[analytics] session placement read failed", {
      event: "analytics_placement_read_failed",
      env,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export async function getPlacementByAttributionToken(
  token: string,
  env: string = getAnalyticsEnvironment(),
): Promise<AnalyticsPlacement | null> {
  if (!isCalendlyAttributionToken(token)) return null;
  try {
    const value = await redis.get<string>(attributionPlacementKey(token, env));
    return isAnalyticsPlacement(value) ? value : null;
  } catch (error) {
    console.warn("[analytics] attribution placement read failed", {
      event: "analytics_attr_placement_read_failed",
      env,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export async function resolveSessionPlacement(
  sessionId: string,
  leadSourceUrl?: string | null,
  env: string = getAnalyticsEnvironment(),
): Promise<AnalyticsPlacement> {
  if (leadSourceUrl) {
    const direct = classifyPlacement(leadSourceUrl);
    if (direct !== "unknown") return direct;
  }

  const cached = await getSessionPlacement(sessionId, env);
  if (cached && cached !== "unknown") return cached;

  try {
    const storedUrl = await getLeadSourceUrl(sessionId);
    const fromStoredUrl = classifyPlacement(storedUrl);
    if (fromStoredUrl !== "unknown") return fromStoredUrl;
  } catch {
    // Fail open: ephemeral lead-source read errors must never block events.
  }

  return "unknown";
}
