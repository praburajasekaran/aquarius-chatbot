import { describe, expect, it } from "vitest";
import {
  ANALYTICS_DEPLOY_CUTOVERS,
  CHAT_STARTED_CUTOVER_UTC,
  CHAT_STARTED_DEPLOY_ID,
  FULL_FUNNEL_CUTOVER_UTC,
  FULL_FUNNEL_DEPLOY_ID,
  classifyCoverageForWindow,
  computeConversionRate,
  doesBackfillOverlapRange,
  formatConversionPercent,
  getWindowCoverage,
} from "@/lib/analytics/coverage";
import { getLocalDateBoundsUtc, PRIMARY_TIMEZONE } from "@/lib/analytics/reporting";

describe("analytics deploy cutover coverage classification", () => {
  // Source: AQC2-8 approved plan (verified Vercel production deploy cutovers)
  it("encodes verified production deploy cutover timestamps separate from PR merge times", () => {
    expect(CHAT_STARTED_CUTOVER_UTC).toBe("2026-10-20T16:18:10Z");
    expect(CHAT_STARTED_DEPLOY_ID).toBe("7205051018");
    expect(FULL_FUNNEL_CUTOVER_UTC).toBe("2026-12-15T06:02:36Z");
    expect(FULL_FUNNEL_DEPLOY_ID).toBe("8558742074");
    expect(ANALYTICS_DEPLOY_CUTOVERS.chat_started.liveAtUtc).toBe(
      "2026-10-20T16:18:10Z",
    );
    expect(ANALYTICS_DEPLOY_CUTOVERS.placement_split.liveAtUtc).toBe(
      "2026-12-15T06:02:36Z",
    );
  });

  // Source: AQC2-8 approved plan (untracked, partial, full across calendar months)
  it("classifies Sydney calendar months before, across, and after production deploy cutovers", () => {
    const sep2026 = getLocalDateBoundsUtc("2026-09-01", "2026-09-30", PRIMARY_TIMEZONE);
    expect(getWindowCoverage(sep2026.startUtcIso, sep2026.endUtcIso)).toEqual({
      chat_started: "untracked",
      placement_split: "untracked",
      enquiry_referred: "untracked",
      payment_completed: "untracked",
      appointment_booked: "untracked",
    });

    const oct2026 = getLocalDateBoundsUtc("2026-10-01", "2026-10-31", PRIMARY_TIMEZONE);
    expect(getWindowCoverage(oct2026.startUtcIso, oct2026.endUtcIso)).toEqual({
      chat_started: "partial",
      placement_split: "untracked",
      enquiry_referred: "untracked",
      payment_completed: "untracked",
      appointment_booked: "untracked",
    });

    const nov2026 = getLocalDateBoundsUtc("2026-11-01", "2026-11-30", PRIMARY_TIMEZONE);
    expect(getWindowCoverage(nov2026.startUtcIso, nov2026.endUtcIso)).toEqual({
      chat_started: "full",
      placement_split: "untracked",
      enquiry_referred: "untracked",
      payment_completed: "untracked",
      appointment_booked: "untracked",
    });

    const dec2026 = getLocalDateBoundsUtc("2026-12-01", "2026-12-31", PRIMARY_TIMEZONE);
    expect(getWindowCoverage(dec2026.startUtcIso, dec2026.endUtcIso)).toEqual({
      chat_started: "full",
      placement_split: "partial",
      enquiry_referred: "partial",
      payment_completed: "partial",
      appointment_booked: "partial",
    });

    const jan2027 = getLocalDateBoundsUtc("2027-01-01", "2027-01-31", PRIMARY_TIMEZONE);
    expect(getWindowCoverage(jan2027.startUtcIso, jan2027.endUtcIso)).toEqual({
      chat_started: "full",
      placement_split: "full",
      enquiry_referred: "full",
      payment_completed: "full",
      appointment_booked: "full",
    });
  });

  it("handles exact half-open boundary instants and invalid windows safely", () => {
    expect(
      classifyCoverageForWindow(
        "2026-12-01T00:00:00Z",
        FULL_FUNNEL_CUTOVER_UTC,
        FULL_FUNNEL_CUTOVER_UTC,
      ),
    ).toBe("untracked");

    expect(
      classifyCoverageForWindow(
        FULL_FUNNEL_CUTOVER_UTC,
        "2026-12-31T00:00:00Z",
        FULL_FUNNEL_CUTOVER_UTC,
      ),
    ).toBe("full");

    expect(
      classifyCoverageForWindow(
        "2026-12-31T00:00:00Z",
        "2026-12-01T00:00:00Z",
        FULL_FUNNEL_CUTOVER_UTC,
      ),
    ).toBe("untracked");
  });

  // Source: AQC2-8 approved plan (conversion rates only on full matching coverage)
  it("computes conversion rates only when numerator and denominator both have full coverage and denominator > 0", () => {
    const valid = computeConversionRate({
      numerator: 26,
      denominator: 84,
      numeratorCoverage: "full",
      denominatorCoverage: "full",
    });
    expect(valid).toBeCloseTo(26 / 84, 6);
    expect(formatConversionPercent(valid)).toBe("31%");

    expect(
      computeConversionRate({
        numerator: 14,
        denominator: 62,
        numeratorCoverage: "partial",
        denominatorCoverage: "full",
      }),
    ).toBeNull();

    expect(
      computeConversionRate({
        numerator: 5,
        denominator: 6,
        numeratorCoverage: "partial",
        denominatorCoverage: "partial",
      }),
    ).toBeNull();

    expect(
      computeConversionRate({
        numerator: 0,
        denominator: 10,
        numeratorCoverage: "untracked",
        denominatorCoverage: "full",
      }),
    ).toBeNull();

    expect(
      computeConversionRate({
        numerator: 5,
        denominator: 0,
        numeratorCoverage: "full",
        denominatorCoverage: "full",
      }),
    ).toBeNull();

    expect(formatConversionPercent(null)).toBeNull();
  });

  it("detects when a manual_backfill snapshot overlaps the reporting range", () => {
    const backfill = {
      source: "manual_backfill" as const,
      window: {
        from: "2026-10-25",
        to: "2026-12-14",
        timeZone: "Australia/Sydney",
      },
      counts: { chat_started: 14 },
    };

    expect(
      doesBackfillOverlapRange(backfill, { from: "2026-12-01", to: "2026-12-31" }),
    ).toBe(true);
    expect(
      doesBackfillOverlapRange(backfill, { from: "2027-01-01", to: "2027-01-31" }),
    ).toBe(false);
    expect(
      doesBackfillOverlapRange(null, { from: "2026-12-01", to: "2026-12-31" }),
    ).toBe(false);
  });
});
