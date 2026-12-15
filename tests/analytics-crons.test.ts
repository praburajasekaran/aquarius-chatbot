import { render } from "@react-email/render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  put: vi.fn(),
  list: vi.fn(),
  del: vi.fn(),
  sendAndLog: vi.fn(),
  redisGet: vi.fn(),
  redisSet: vi.fn(),
  redisDel: vi.fn(),
  getAnalyticsSummary: vi.fn(),
}));

vi.mock("@vercel/blob", () => ({
  put: mocks.put,
  list: mocks.list,
  del: mocks.del,
}));

vi.mock("@/lib/resend", () => ({
  sendAndLog: mocks.sendAndLog,
}));

vi.mock("@/lib/kv", () => ({
  redis: {
    get: mocks.redisGet,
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

import { GET as archiveGet } from "@/app/api/cron/analytics-archive/route";
import { GET as reportGet } from "@/app/api/cron/analytics-report/route";
import { GET as cleanupGet } from "@/app/api/cron/upload-cleanup/route";
import type { NextRequest } from "next/server";

function mockSummary() {
  const totals = {
    chat_started: 5,
    enquiry_referred: 3,
    payment_completed: 2,
    appointment_booked: 2,
  };
  const zero = {
    chat_started: 0,
    enquiry_referred: 0,
    payment_completed: 0,
    appointment_booked: 0,
  };
  const byPlacement = {
    criminal_defence: totals,
    main_site_criminal: zero,
    main_site_other: zero,
    other: zero,
    unknown: zero,
    legacy_unsplit: zero,
  };
  const block = (timeZone: string) => ({
    timeZone,
    startUtcIso: "2026-09-30T14:00:00.000Z",
    endUtcIso: "2026-10-31T13:00:00.000Z",
    totals,
    byPlacement,
    byUrgency: {
      enquiry_referred: { urgent: 1, non_urgent: 2, unknown: 0 },
      payment_completed: { urgent: 1, non_urgent: 1, unknown: 0 },
    },
    daily: [],
  });
  return {
    schemaVersion: 1 as const,
    environment: "production",
    generatedAtUtc: "2026-11-01T01:00:00.000Z",
    range: { from: "2026-10-01", to: "2026-10-31", preset: "last_month" as const },
    primary: block("Australia/Sydney"),
    companionIst: block("Asia/Kolkata"),
    backfill: null,
  };
}

describe("analytics archive, upload-cleanup guard, and disabled-by-default weekly report crons", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("CRON_SECRET", "cron-secret-xyz");
    vi.stubEnv("VERCEL_ENV", "production");
    mocks.getAnalyticsSummary.mockResolvedValue(mockSummary());
    mocks.put.mockResolvedValue({ pathname: "analytics-archive/production/2026-10.json" });
    mocks.redisGet.mockResolvedValue(null);
    mocks.redisSet.mockResolvedValue("OK");
    mocks.redisDel.mockResolvedValue(1);
    mocks.sendAndLog.mockResolvedValue({ id: "email-1" });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("archives monthly non-PII JSON to private Vercel Blob and enforces CRON_SECRET", async () => {
    const unauth = await archiveGet(new Request("https://app.test/api/cron/analytics-archive"));
    expect(unauth.status).toBe(401);

    const ok = await archiveGet(
      new Request("https://app.test/api/cron/analytics-archive", {
        headers: { Authorization: "Bearer cron-secret-xyz" },
      }),
    );
    expect(ok.status).toBe(200);
    expect(mocks.put).toHaveBeenCalledWith(
      expect.stringMatching(/^analytics-archive\/production\/\d{4}-\d{2}\.json$/),
      expect.any(String),
      expect.objectContaining({
        access: "private",
        contentType: "application/json",
        addRandomSuffix: false,
      }),
    );
  });

  it("preserves analytics-archive blobs during upload-cleanup while deleting stale uploads", async () => {
    const oldDate = new Date(Date.now() - 45 * 24 * 60 * 60 * 1000).toISOString();
    mocks.list.mockResolvedValueOnce({
      blobs: [
        {
          url: "https://blob.test/analytics-archive/production/2026-09.json",
          pathname: "analytics-archive/production/2026-09.json",
          uploadedAt: oldDate,
        },
        {
          url: "https://blob.test/uploads/sess-1/charge-sheet.pdf",
          pathname: "uploads/sess-1/charge-sheet.pdf",
          uploadedAt: oldDate,
        },
      ],
      cursor: undefined,
    });

    const req = new Request("https://app.test/api/cron/upload-cleanup", {
      headers: { Authorization: "Bearer cron-secret-xyz" },
    }) as unknown as NextRequest;

    const res = await cleanupGet(req);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ deleted: 1 });
    expect(mocks.del).toHaveBeenCalledWith([
      "https://blob.test/uploads/sess-1/charge-sheet.pdf",
    ]);
  });

  it("keeps weekly analytics digest disabled by default with zero Resend calls", async () => {
    // Source: standing client-email rule 2a84b52f-862a-4e0f-988a-7a1a753ea396
    vi.stubEnv("ANALYTICS_REPORT_DELIVERY_ENABLED", "");
    vi.stubEnv("FIRM_NOTIFY_EMAIL", "firm@aquariuslawyers.com.au");

    const res = await reportGet(
      new Request("https://app.test/api/cron/analytics-report", {
        headers: { Authorization: "Bearer cron-secret-xyz" },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: "disabled",
      reason: "delivery_disabled",
    });
    expect(mocks.sendAndLog).not.toHaveBeenCalled();
  });

  it("fails closed with 500 when CRON_SECRET is unset on archive and weekly report routes", async () => {
    vi.stubEnv("CRON_SECRET", "");

    const archiveRes = await archiveGet(
      new Request("https://app.test/api/cron/analytics-archive", {
        headers: { Authorization: "Bearer anything" },
      }),
    );
    expect(archiveRes.status).toBe(500);

    const reportRes = await reportGet(
      new Request("https://app.test/api/cron/analytics-report", {
        headers: { Authorization: "Bearer anything" },
      }),
    );
    expect(reportRes.status).toBe(500);
    expect(mocks.sendAndLog).not.toHaveBeenCalled();
  });

  it("fails closed when enabled without ANALYTICS_REPORT_EMAIL, deduplicates atomically with NX, and rolls back lock on send failure", async () => {
    vi.stubEnv("ANALYTICS_REPORT_DELIVERY_ENABLED", "true");
    vi.stubEnv("RESEND_FROM_EMAIL", "Aquarius <noreply@aquariuslawyers.com.au>");
    vi.stubEnv("FIRM_NOTIFY_EMAIL", "firm@aquariuslawyers.com.au");
    vi.stubEnv("ANALYTICS_REPORT_EMAIL", "");

    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const misconfigured = await reportGet(
      new Request("https://app.test/api/cron/analytics-report", {
        headers: { Authorization: "Bearer cron-secret-xyz" },
      }),
    );
    expect(misconfigured.status).toBe(500);
    expect(mocks.sendAndLog).not.toHaveBeenCalled();

    // Redis lock outage fails closed with 503
    vi.stubEnv("ANALYTICS_REPORT_EMAIL", "internal-analytics@aquariuslawyers.com.au");
    mocks.redisSet.mockRejectedValueOnce(new Error("redis unavailable"));
    const outage = await reportGet(
      new Request("https://app.test/api/cron/analytics-report", {
        headers: { Authorization: "Bearer cron-secret-xyz" },
      }),
    );
    expect(outage.status).toBe(503);
    expect(mocks.sendAndLog).not.toHaveBeenCalled();

    // First send succeeds and acquires NX lock
    const sent = await reportGet(
      new Request("https://app.test/api/cron/analytics-report", {
        headers: { Authorization: "Bearer cron-secret-xyz" },
      }),
    );
    expect(sent.status).toBe(200);
    expect(mocks.redisSet).toHaveBeenCalledWith(
      expect.stringMatching(/^analytics:v1:production:weekly-report-sent:/),
      expect.any(String),
      expect.objectContaining({ nx: true }),
    );
    expect(mocks.sendAndLog).toHaveBeenCalledTimes(1);
    expect(mocks.sendAndLog.mock.calls[0][0].to).toBe(
      "internal-analytics@aquariuslawyers.com.au",
    );

    // Duplicate/concurrent invocation sees NX miss and skips without sending
    mocks.redisSet.mockResolvedValueOnce(null);
    const duplicate = await reportGet(
      new Request("https://app.test/api/cron/analytics-report", {
        headers: { Authorization: "Bearer cron-secret-xyz" },
      }),
    );
    expect(duplicate.status).toBe(200);
    expect(await duplicate.json()).toMatchObject({
      status: "skipped",
      reason: "already_sent_for_window",
    });
    expect(mocks.sendAndLog).toHaveBeenCalledTimes(1);

    // Send failure releases dedupe lock via redis.del
    mocks.sendAndLog.mockRejectedValueOnce(new Error("resend down"));
    const failed = await reportGet(
      new Request("https://app.test/api/cron/analytics-report", {
        headers: { Authorization: "Bearer cron-secret-xyz" },
      }),
    );
    expect(failed.status).toBe(500);
    expect(mocks.redisDel).toHaveBeenCalledWith(
      expect.stringMatching(/^analytics:v1:production:weekly-report-sent:/),
    );
    errSpy.mockRestore();
  });

  it("includes unknown urgency counts in weekly digest email only when greater than zero", async () => {
    vi.stubEnv("ANALYTICS_REPORT_DELIVERY_ENABLED", "true");
    vi.stubEnv("RESEND_FROM_EMAIL", "Aquarius <noreply@aquariuslawyers.com.au>");
    vi.stubEnv("ANALYTICS_REPORT_EMAIL", "internal-analytics@aquariuslawyers.com.au");

    const withUnknown = mockSummary();
    withUnknown.primary.totals.payment_completed = 3;
    withUnknown.primary.byUrgency.payment_completed = {
      urgent: 1,
      non_urgent: 1,
      unknown: 1,
    };
    mocks.getAnalyticsSummary.mockResolvedValueOnce(withUnknown);

    const res = await reportGet(
      new Request("https://app.test/api/cron/analytics-report", {
        headers: { Authorization: "Bearer cron-secret-xyz" },
      }),
    );
    expect(res.status).toBe(200);
    const html = await render(mocks.sendAndLog.mock.calls[0][0].react);
    expect(html).toContain("3 (urgent: 1, non-urgent: 1, unknown: 1)");
    expect(html).toContain("3 (urgent: 1, non-urgent: 2)");
  });
});
