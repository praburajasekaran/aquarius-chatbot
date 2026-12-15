import { readFileSync } from "node:fs";
import path from "node:path";
import { render } from "@react-email/render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  sendAndLog: vi.fn(),
  redisSet: vi.fn(),
  redisDel: vi.fn(),
  getAnalyticsSummary: vi.fn(),
}));

vi.mock("@/lib/resend", () => ({
  sendAndLog: mocks.sendAndLog,
}));

vi.mock("@/lib/kv", () => ({
  redis: {
    set: mocks.redisSet,
    del: mocks.redisDel,
  },
}));

vi.mock("@/lib/analytics/reporting", async () => {
  const actual = await vi.importActual<typeof import("@/lib/analytics/reporting")>(
    "@/lib/analytics/reporting",
  );
  return {
    ...actual,
    getAnalyticsSummary: mocks.getAnalyticsSummary,
  };
});

import { GET as monthlyReportGet } from "@/app/api/cron/analytics-monthly-report/route";
import AnalyticsMonthlyReportEmail from "@/lib/email/templates/analytics-monthly-report";
import {
  COMPANION_TIMEZONE,
  getLocalDateBoundsUtc,
  PRIMARY_TIMEZONE,
  type AnalyticsSummaryResponse,
} from "@/lib/analytics/reporting";

function zeroTotals() {
  return {
    chat_started: 0,
    enquiry_referred: 0,
    payment_completed: 0,
    appointment_booked: 0,
  };
}

function buildSummaryFixture(opts: {
  from: string;
  to: string;
  totals: {
    chat_started: number;
    enquiry_referred: number;
    payment_completed: number;
    appointment_booked: number;
  };
  legacyChats?: number;
  unknownUrgency?: number;
  backfill?: AnalyticsSummaryResponse["backfill"];
}): AnalyticsSummaryResponse {
  const primaryBounds = getLocalDateBoundsUtc(opts.from, opts.to, PRIMARY_TIMEZONE);
  const istBounds = getLocalDateBoundsUtc(opts.from, opts.to, COMPANION_TIMEZONE);
  const legacyChats = opts.legacyChats ?? 0;
  const criminalChats = Math.max(0, opts.totals.chat_started - legacyChats);

  const byPlacement = {
    criminal_defence: {
      chat_started: criminalChats,
      enquiry_referred: opts.totals.enquiry_referred,
      payment_completed: opts.totals.payment_completed,
      appointment_booked: opts.totals.appointment_booked,
    },
    main_site_criminal: zeroTotals(),
    main_site_other: zeroTotals(),
    other: zeroTotals(),
    unknown: zeroTotals(),
    legacy_unsplit: {
      chat_started: legacyChats,
      enquiry_referred: 0,
      payment_completed: 0,
      appointment_booked: 0,
    },
  };

  const unknownUrgency = opts.unknownUrgency ?? 0;
  const enquiryUrgent = Math.floor(opts.totals.enquiry_referred / 3);
  const enquiryNonUrgent = Math.max(
    0,
    opts.totals.enquiry_referred - enquiryUrgent - unknownUrgency,
  );
  const paidUrgent = Math.floor(opts.totals.payment_completed / 3);
  const paidNonUrgent = Math.max(0, opts.totals.payment_completed - paidUrgent);

  return {
    schemaVersion: 1,
    environment: "production",
    generatedAtUtc: "2027-02-01T03:30:00.000Z",
    range: { from: opts.from, to: opts.to, preset: "last_month" },
    primary: {
      timeZone: PRIMARY_TIMEZONE,
      startUtcIso: primaryBounds.startUtcIso,
      endUtcIso: primaryBounds.endUtcIso,
      totals: opts.totals,
      byPlacement,
      byUrgency: {
        enquiry_referred: {
          urgent: enquiryUrgent,
          non_urgent: enquiryNonUrgent,
          unknown: unknownUrgency,
        },
        payment_completed: {
          urgent: paidUrgent,
          non_urgent: paidNonUrgent,
          unknown: 0,
        },
      },
      daily: [],
    },
    companionIst: {
      timeZone: COMPANION_TIMEZONE,
      startUtcIso: istBounds.startUtcIso,
      endUtcIso: istBounds.endUtcIso,
      totals: opts.totals,
      byPlacement,
      byUrgency: {
        enquiry_referred: {
          urgent: enquiryUrgent,
          non_urgent: enquiryNonUrgent,
          unknown: unknownUrgency,
        },
        payment_completed: {
          urgent: paidUrgent,
          non_urgent: paidNonUrgent,
          unknown: 0,
        },
      },
      daily: [],
    },
    backfill: opts.backfill ?? null,
  };
}

describe("monthly Ask Banjo analytics email cron route and schedule", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.useFakeTimers();
    // 1 Feb 2027 03:30 UTC = 9:00 AM IST / 2:30 PM AEDT -> previous Sydney month is 2027-01
    vi.setSystemTime(new Date("2027-02-01T03:30:00.000Z"));
    vi.stubEnv("CRON_SECRET", "cron-secret-monthly");
    vi.stubEnv("VERCEL_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_URL", "https://aquarius-chatbot-nine.vercel.app");
    mocks.redisSet.mockResolvedValue("OK");
    mocks.redisDel.mockResolvedValue(1);
    mocks.sendAndLog.mockResolvedValue({ id: "email-monthly-1" });
    mocks.getAnalyticsSummary.mockResolvedValue(
      buildSummaryFixture({
        from: "2027-01-01",
        to: "2027-01-31",
        totals: {
          chat_started: 84,
          enquiry_referred: 26,
          payment_completed: 11,
          appointment_booked: 9,
        },
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
  });

  // Source: AQC2-8 approved plan (vercel.json 30 3 1 * * UTC, weekly cron untouched)
  it("registers 30 3 1 * * UTC in vercel.json and leaves weekly analytics-report untouched", () => {
    const raw = readFileSync(path.join(process.cwd(), "vercel.json"), "utf8");
    const parsed = JSON.parse(raw) as {
      crons: Array<{ path: string; schedule: string }>;
    };
    expect(parsed.crons).toContainEqual({
      path: "/api/cron/analytics-monthly-report",
      schedule: "30 3 1 * *",
    });
    expect(parsed.crons).toContainEqual({
      path: "/api/cron/analytics-report",
      schedule: "0 0 * * 1",
    });
  });

  // Source: AQC2-8 approved plan (CRON_SECRET auth: 500 unset, 401 mismatch)
  it("enforces CRON_SECRET with 500 when unset and 401 on invalid bearer token", async () => {
    vi.stubEnv("CRON_SECRET", "");
    const misconfigured = await monthlyReportGet(
      new Request("https://app.test/api/cron/analytics-monthly-report", {
        headers: { Authorization: "Bearer anything" },
      }),
    );
    expect(misconfigured.status).toBe(500);

    vi.stubEnv("CRON_SECRET", "cron-secret-monthly");
    const unauthorized = await monthlyReportGet(
      new Request("https://app.test/api/cron/analytics-monthly-report", {
        headers: { Authorization: "Bearer wrong-secret" },
      }),
    );
    expect(unauthorized.status).toBe(401);
    expect(mocks.sendAndLog).not.toHaveBeenCalled();
  });

  // Source: AQC2-8 approved plan (default-disabled gate, zero sends)
  it("stays disabled by default with zero Resend sends even when other email env vars are set", async () => {
    vi.stubEnv("ANALYTICS_MONTHLY_REPORT_DELIVERY_ENABLED", "");
    vi.stubEnv("FIRM_NOTIFY_EMAIL", "firm@aquariuslawyers.com.au");
    vi.stubEnv("ANALYTICS_REPORT_EMAIL", "weekly@aquariuslawyers.com.au");
    vi.stubEnv("ANALYTICS_MONTHLY_REPORT_EMAIL", "prabu@paretoid.com");

    const res = await monthlyReportGet(
      new Request("https://app.test/api/cron/analytics-monthly-report", {
        headers: { Authorization: "Bearer cron-secret-monthly" },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      status: "disabled",
      reason: "delivery_disabled",
      environment: "production",
      month: "2027-01",
      window: { from: "2027-01-01", to: "2027-01-31" },
    });
    expect(mocks.redisSet).not.toHaveBeenCalled();
    expect(mocks.sendAndLog).not.toHaveBeenCalled();
  });

  // Source: Captain request & AQC2-8 approved plan (strict prabu@paretoid.com allowlist)
  it("refuses missing or non-allowlisted recipients and never falls back to FIRM_NOTIFY_EMAIL or ANALYTICS_REPORT_EMAIL", async () => {
    vi.stubEnv("ANALYTICS_MONTHLY_REPORT_DELIVERY_ENABLED", "true");
    vi.stubEnv("RESEND_FROM_EMAIL", "Aquarius <noreply@aquariuslawyers.com.au>");
    vi.stubEnv("FIRM_NOTIFY_EMAIL", "firm@aquariuslawyers.com.au");
    vi.stubEnv("ANALYTICS_REPORT_EMAIL", "prabu@paretoid.com");
    vi.stubEnv("ANALYTICS_MONTHLY_REPORT_EMAIL", "");

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const missing = await monthlyReportGet(
      new Request("https://app.test/api/cron/analytics-monthly-report", {
        headers: { Authorization: "Bearer cron-secret-monthly" },
      }),
    );
    expect(missing.status).toBe(500);
    expect(await missing.json()).toEqual({ error: "email_configuration_missing" });
    expect(mocks.sendAndLog).not.toHaveBeenCalled();

    vi.stubEnv("ANALYTICS_MONTHLY_REPORT_EMAIL", "client@aquariuslawyers.com.au");
    const disallowed = await monthlyReportGet(
      new Request("https://app.test/api/cron/analytics-monthly-report", {
        headers: { Authorization: "Bearer cron-secret-monthly" },
      }),
    );
    expect(disallowed.status).toBe(500);
    expect(await disallowed.json()).toEqual({ error: "recipient_not_allowed" });
    expect(mocks.redisSet).not.toHaveBeenCalled();
    expect(mocks.sendAndLog).not.toHaveBeenCalled();

    errSpy.mockRestore();
  });

  // Source: AQC2-8 approved plan (atomic Redis NX dedupe 45d TTL, 503 fail-closed, rollback on send error)
  it("acquires 45-day Redis NX monthly lock, fails closed on outage, skips duplicates, and rolls back on send error", async () => {
    vi.stubEnv("ANALYTICS_MONTHLY_REPORT_DELIVERY_ENABLED", "true");
    vi.stubEnv("RESEND_FROM_EMAIL", "Aquarius <noreply@aquariuslawyers.com.au>");
    vi.stubEnv("ANALYTICS_MONTHLY_REPORT_EMAIL", "Prabu@Paretoid.com");

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    // Redis outage -> 503 fail-closed
    mocks.redisSet.mockRejectedValueOnce(new Error("redis timeout"));
    const outage = await monthlyReportGet(
      new Request("https://app.test/api/cron/analytics-monthly-report", {
        headers: { Authorization: "Bearer cron-secret-monthly" },
      }),
    );
    expect(outage.status).toBe(503);
    expect(mocks.sendAndLog).not.toHaveBeenCalled();

    // First send succeeds and sets NX lock with 45-day TTL
    const ok = await monthlyReportGet(
      new Request("https://app.test/api/cron/analytics-monthly-report", {
        headers: { Authorization: "Bearer cron-secret-monthly" },
      }),
    );
    expect(ok.status).toBe(200);
    expect(mocks.redisSet).toHaveBeenCalledWith(
      "analytics:v1:production:monthly-report-sent:2027-01",
      "2027-02-01T03:30:00.000Z",
      { nx: true, ex: 45 * 24 * 60 * 60 },
    );
    expect(mocks.getAnalyticsSummary).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "2027-01-01",
        to: "2027-01-31",
        preset: "last_month",
        includeBackfill: true,
        env: "production",
      }),
    );
    expect(mocks.sendAndLog).toHaveBeenCalledTimes(1);
    expect(mocks.sendAndLog.mock.calls[0][0]).toMatchObject({
      to: "prabu@paretoid.com",
      subject: "Ask Banjo Monthly Performance Report — January 2027",
    });

    // Duplicate invocation skips without sending
    mocks.redisSet.mockResolvedValueOnce(null);
    const dup = await monthlyReportGet(
      new Request("https://app.test/api/cron/analytics-monthly-report", {
        headers: { Authorization: "Bearer cron-secret-monthly" },
      }),
    );
    expect(dup.status).toBe(200);
    expect(await dup.json()).toMatchObject({
      status: "skipped",
      reason: "already_sent_for_month",
      month: "2027-01",
    });
    expect(mocks.sendAndLog).toHaveBeenCalledTimes(1);

    // Resend error rolls back NX lock
    mocks.sendAndLog.mockRejectedValueOnce(new Error("resend 500"));
    const failed = await monthlyReportGet(
      new Request("https://app.test/api/cron/analytics-monthly-report", {
        headers: { Authorization: "Bearer cron-secret-monthly" },
      }),
    );
    expect(failed.status).toBe(500);
    expect(mocks.redisDel).toHaveBeenCalledWith(
      "analytics:v1:production:monthly-report-sent:2027-01",
    );

    errSpy.mockRestore();
  });
});

describe("AnalyticsMonthlyReportEmail template rendering", () => {
  // Source: Captain request & AQC2-8 approved plan (full month, bottom IST footer, zero PII, showFooter=false)
  it("renders full-month Jan 2027 report with client-friendly summary, urgency split, bottom IST reconciliation, and zero PII", async () => {
    const summary = buildSummaryFixture({
      from: "2027-01-01",
      to: "2027-01-31",
      totals: {
        chat_started: 84,
        enquiry_referred: 26,
        payment_completed: 11,
        appointment_booked: 9,
      },
      unknownUrgency: 0,
    });

    const html = await render(
      AnalyticsMonthlyReportEmail({
        summary,
        month: "2027-01",
        istCompanionPlacement: "bottom-reconciliation",
      }),
    );

    // Omits visitor inquiry footer (showFooter={false})
    expect(html).not.toContain("in response to your inquiry");
    expect(html).toContain("Ask Banjo Monthly Report — January 2027");
    expect(html).toContain("31% of chats");
    expect(html).toContain("42% of enquiries");
    expect(html).toContain("82% of paid consultations");
    expect(html).toContain("8 urgent, 18 standard");
    expect(html).not.toContain("0 unknown");

    // Bottom reconciliation sits after placement table
    const placementIdx = html.indexOf("Performance by Website Placement");
    const istIdx = html.indexOf("Internal reconciliation — Asia/Kolkata (IST)");
    expect(placementIdx).toBeGreaterThan(-1);
    expect(istIdx).toBeGreaterThan(placementIdx);

    // Zero-PII check on rendered text content (strip HTML tags and attributes)
    const plainText = html.replace(/<[^>]+>/g, " ");
    expect(plainText).not.toMatch(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i);
    expect(plainText).not.toMatch(/\b[0-9a-f]{64}\b/i);
    expect(plainText).not.toMatch(/https?:\/\//i);
    expect(plainText).not.toMatch(/calendly\.com/i);
  });

  // Source: AQC2-8 approved plan (unknown urgency shown only if > 0)
  it("shows unknown urgency count only when greater than zero", async () => {
    const summary = buildSummaryFixture({
      from: "2027-01-01",
      to: "2027-01-31",
      totals: {
        chat_started: 20,
        enquiry_referred: 10,
        payment_completed: 4,
        appointment_booked: 3,
      },
      unknownUrgency: 2,
    });

    const html = await render(
      AnalyticsMonthlyReportEmail({ summary, month: "2027-01" }),
    );
    expect(html).toContain("3 urgent, 5 standard, 2 unknown");
    // payment_completed has unknown=0 so must not include "0 unknown"
    expect(html).not.toContain("0 unknown");
  });

  // Source: AQC2-8 approved plan (Dec 2026 partial month, legacy_unsplit label, separate manual_backfill)
  it("renders Dec 2026 partial-month gaps without misleading rates, labels legacy_unsplit clearly, and isolates manual_backfill", async () => {
    const summary = buildSummaryFixture({
      from: "2026-12-01",
      to: "2026-12-31",
      totals: {
        chat_started: 62,
        enquiry_referred: 14,
        payment_completed: 6,
        appointment_booked: 5,
      },
      legacyChats: 28,
      backfill: {
        source: "manual_backfill",
        window: {
          from: "2026-10-25",
          to: "2026-12-14",
          timeZone: "Australia/Sydney",
        },
        counts: {
          chat_started: 14,
          enquiry_referred: null,
          payment_completed: null,
          appointment_booked: null,
        },
        provenance: "Redis chat_started snapshot before PR 120 deploy",
      },
    });

    const html = await render(
      AnalyticsMonthlyReportEmail({ summary, month: "2026-12" }),
    );

    expect(html).toContain("Recorded before site breakdown went live");
    expect(html).toContain("14*");
    expect(html).toContain("Partial month (tracked from 15 Dec 2026)");
    expect(html).toContain("earlier activity in December 2026 is not tracked and is not zero");
    expect(html).toContain("— (rate requires full-month coverage)");
    expect(html).not.toContain("23% of chats");
    // Backfill is separate and never merged into live 62 chats (not 76)
    expect(html).toContain("Historical backfill (external export — separate from live totals)");
    expect(html).toContain("never added to live automated counts above");
    expect(html).not.toContain(">76<");
  });

  // Source: AQC2-8 approved plan (untracked pre-cutover month never renders as 0)
  it("renders Not tracked instead of 0 for pre-cutover months", async () => {
    const summary = buildSummaryFixture({
      from: "2026-09-01",
      to: "2026-09-30",
      totals: zeroTotals(),
    });

    const html = await render(
      AnalyticsMonthlyReportEmail({ summary, month: "2026-09" }),
    );

    expect(html).toContain("Not tracked");
    expect(html).toContain("represent pre-tracking gaps rather than zero activity");
    expect(html).not.toContain("Chats: <strong>0</strong>");
  });

  it("supports inline-beside-sydney IST companion placement when requested", async () => {
    const summary = buildSummaryFixture({
      from: "2027-01-01",
      to: "2027-01-31",
      totals: {
        chat_started: 10,
        enquiry_referred: 4,
        payment_completed: 2,
        appointment_booked: 2,
      },
    });

    const html = await render(
      AnalyticsMonthlyReportEmail({
        summary,
        month: "2027-01",
        istCompanionPlacement: "inline-beside-sydney",
      }),
    );

    const istIdx = html.indexOf("Internal reconciliation — Asia/Kolkata (IST)");
    const placementIdx = html.indexOf("Performance by Website Placement");
    expect(istIdx).toBeGreaterThan(-1);
    expect(placementIdx).toBeGreaterThan(istIdx);
  });
});
