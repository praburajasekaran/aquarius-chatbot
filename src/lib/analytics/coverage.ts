import type { AnalyticsMetric } from "@/lib/analytics/events";
import type { ManualBackfillSnapshot } from "@/lib/analytics/reporting";

// Verified Vercel production deployment cutover timestamps (separate from PR merge times).
// PR #118 (chat_started durable Redis key): Vercel production deploy 7205051018
export const CHAT_STARTED_CUTOVER_UTC = "2026-10-20T16:18:10Z";
export const CHAT_STARTED_DEPLOY_ID = "7205051018";

// PR #120 (placement split + enquiry_referred, payment_completed, appointment_booked):
// Vercel production deploy 8558742074
export const FULL_FUNNEL_CUTOVER_UTC = "2026-12-15T06:02:36Z";
export const FULL_FUNNEL_DEPLOY_ID = "8558742074";

export type CoverageStatus = "full" | "partial" | "untracked";
export type CoverageKey = AnalyticsMetric | "placement_split";

export interface DeployCutover {
  liveAtUtc: string;
  liveAtMs: number;
  deployId: string;
}

export const ANALYTICS_DEPLOY_CUTOVERS: Record<CoverageKey, DeployCutover> = {
  chat_started: {
    liveAtUtc: CHAT_STARTED_CUTOVER_UTC,
    liveAtMs: Date.parse(CHAT_STARTED_CUTOVER_UTC),
    deployId: CHAT_STARTED_DEPLOY_ID,
  },
  placement_split: {
    liveAtUtc: FULL_FUNNEL_CUTOVER_UTC,
    liveAtMs: Date.parse(FULL_FUNNEL_CUTOVER_UTC),
    deployId: FULL_FUNNEL_DEPLOY_ID,
  },
  enquiry_referred: {
    liveAtUtc: FULL_FUNNEL_CUTOVER_UTC,
    liveAtMs: Date.parse(FULL_FUNNEL_CUTOVER_UTC),
    deployId: FULL_FUNNEL_DEPLOY_ID,
  },
  payment_completed: {
    liveAtUtc: FULL_FUNNEL_CUTOVER_UTC,
    liveAtMs: Date.parse(FULL_FUNNEL_CUTOVER_UTC),
    deployId: FULL_FUNNEL_DEPLOY_ID,
  },
  appointment_booked: {
    liveAtUtc: FULL_FUNNEL_CUTOVER_UTC,
    liveAtMs: Date.parse(FULL_FUNNEL_CUTOVER_UTC),
    deployId: FULL_FUNNEL_DEPLOY_ID,
  },
};

export type WindowCoverage = Record<CoverageKey, CoverageStatus>;

/**
 * Classifies a half-open UTC reporting window [startUtcIso, endUtcIso) against
 * a metric's verified production deploy cutover timestamp.
 */
export function classifyCoverageForWindow(
  startUtcIso: string,
  endUtcIso: string,
  cutoverUtcIso: string,
): CoverageStatus {
  const startMs = Date.parse(startUtcIso);
  const endMs = Date.parse(endUtcIso);
  const cutoverMs = Date.parse(cutoverUtcIso);

  if (
    !Number.isFinite(startMs) ||
    !Number.isFinite(endMs) ||
    !Number.isFinite(cutoverMs) ||
    endMs <= startMs
  ) {
    return "untracked";
  }

  if (endMs <= cutoverMs) {
    return "untracked";
  }
  if (startMs >= cutoverMs) {
    return "full";
  }
  return "partial";
}

export function getWindowCoverage(
  startUtcIso: string,
  endUtcIso: string,
): WindowCoverage {
  return {
    chat_started: classifyCoverageForWindow(
      startUtcIso,
      endUtcIso,
      ANALYTICS_DEPLOY_CUTOVERS.chat_started.liveAtUtc,
    ),
    placement_split: classifyCoverageForWindow(
      startUtcIso,
      endUtcIso,
      ANALYTICS_DEPLOY_CUTOVERS.placement_split.liveAtUtc,
    ),
    enquiry_referred: classifyCoverageForWindow(
      startUtcIso,
      endUtcIso,
      ANALYTICS_DEPLOY_CUTOVERS.enquiry_referred.liveAtUtc,
    ),
    payment_completed: classifyCoverageForWindow(
      startUtcIso,
      endUtcIso,
      ANALYTICS_DEPLOY_CUTOVERS.payment_completed.liveAtUtc,
    ),
    appointment_booked: classifyCoverageForWindow(
      startUtcIso,
      endUtcIso,
      ANALYTICS_DEPLOY_CUTOVERS.appointment_booked.liveAtUtc,
    ),
  };
}

/**
 * Computes a conversion ratio (numerator / denominator) only when both metrics
 * have full coverage across the window and denominator > 0. Returns null
 * otherwise so partial or untracked windows never produce misleading rates.
 */
export function computeConversionRate(params: {
  numerator: number;
  denominator: number;
  numeratorCoverage: CoverageStatus;
  denominatorCoverage: CoverageStatus;
}): number | null {
  if (
    params.numeratorCoverage !== "full" ||
    params.denominatorCoverage !== "full"
  ) {
    return null;
  }
  if (
    !Number.isFinite(params.numerator) ||
    !Number.isFinite(params.denominator) ||
    params.denominator <= 0 ||
    params.numerator < 0
  ) {
    return null;
  }
  return params.numerator / params.denominator;
}

export function formatConversionPercent(ratio: number | null): string | null {
  if (ratio === null || !Number.isFinite(ratio)) return null;
  return `${Math.round(ratio * 100)}%`;
}

export function doesBackfillOverlapRange(
  backfill: ManualBackfillSnapshot | null,
  range: { from: string; to: string },
): boolean {
  if (!backfill) return false;
  return backfill.window.from <= range.to && backfill.window.to >= range.from;
}

export function formatCutoverDate(
  cutoverUtcIso: string,
  timeZone: string = "Australia/Sydney",
): string {
  const ms = Date.parse(cutoverUtcIso);
  if (!Number.isFinite(ms)) return cutoverUtcIso;
  return new Intl.DateTimeFormat("en-AU", {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(new Date(ms));
}
