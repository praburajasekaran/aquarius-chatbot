import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  limit: vi.fn(),
  getAnalyticsSummary: vi.fn(),
}));

vi.mock("@/lib/rate-limit", () => ({
  analyticsSummaryLimiter: { limit: mocks.limit },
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

import { GET } from "@/app/api/analytics/summary/route";
import type { AnalyticsSummaryResponse } from "@/lib/analytics/reporting";

function makeSummary(): AnalyticsSummaryResponse {
  const emptyTotals = {
    chat_started: 3,
    enquiry_referred: 2,
    payment_completed: 1,
    appointment_booked: 1,
  };
  const zeroTotals = {
    chat_started: 0,
    enquiry_referred: 0,
    payment_completed: 0,
    appointment_booked: 0,
  };
  const byPlacement = {
    criminal_defence: emptyTotals,
    main_site_criminal: zeroTotals,
    main_site_other: zeroTotals,
    other: zeroTotals,
    unknown: zeroTotals,
    legacy_unsplit: zeroTotals,
  };
  const block = (timeZone: string, startUtcIso: string, endUtcIso: string) => ({
    timeZone,
    startUtcIso,
    endUtcIso,
    totals: emptyTotals,
    byPlacement,
    byUrgency: {
      enquiry_referred: { urgent: 1, non_urgent: 1, unknown: 0 },
      payment_completed: { urgent: 0, non_urgent: 1, unknown: 0 },
    },
    daily: [
      {
        date: "2026-10-25",
        startUtcIso,
        endUtcIso,
        totals: emptyTotals,
        byPlacement,
      },
    ],
  });

  return {
    schemaVersion: 1,
    environment: "production",
    generatedAtUtc: "2026-10-26T00:00:00.000Z",
    range: { from: "2026-10-25", to: "2026-10-25", preset: null },
    primary: block("Australia/Sydney", "2026-10-24T13:00:00.000Z", "2026-10-25T13:00:00.000Z"),
    companionIst: block("Asia/Kolkata", "2026-10-24T18:30:00.000Z", "2026-10-25T18:30:00.000Z"),
    backfill: null,
  };
}

describe("GET /api/analytics/summary", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("ANALYTICS_READ_TOKEN", "secret-read-token-123");
    mocks.limit.mockResolvedValue({ success: true });
    mocks.getAnalyticsSummary.mockResolvedValue(makeSummary());
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("fails closed with 500 when ANALYTICS_READ_TOKEN is unset", async () => {
    vi.stubEnv("ANALYTICS_READ_TOKEN", "");
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});

    const res = await GET(new Request("https://app.test/api/analytics/summary"));
    expect(res.status).toBe(500);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    errSpy.mockRestore();
  });

  it("rejects missing or mismatched Bearer tokens with 401 and Cache-Control: no-store", async () => {
    const res1 = await GET(new Request("https://app.test/api/analytics/summary"));
    expect(res1.status).toBe(401);
    expect(res1.headers.get("Cache-Control")).toBe("no-store");

    const res2 = await GET(
      new Request("https://app.test/api/analytics/summary", {
        headers: { Authorization: "Bearer wrong-token" },
      }),
    );
    expect(res2.status).toBe(401);
    expect(res2.headers.get("Cache-Control")).toBe("no-store");
  });

  it("returns 429 when rate-limited", async () => {
    mocks.limit.mockResolvedValueOnce({ success: false });
    const res = await GET(
      new Request("https://app.test/api/analytics/summary", {
        headers: { Authorization: "Bearer secret-read-token-123" },
      }),
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("validates query parameters and returns 400 on invalid format or dates", async () => {
    const badFormat = await GET(
      new Request("https://app.test/api/analytics/summary?format=xml", {
        headers: { Authorization: "Bearer secret-read-token-123" },
      }),
    );
    expect(badFormat.status).toBe(400);

    const badDate = await GET(
      new Request("https://app.test/api/analytics/summary?from=2026-10-25", {
        headers: { Authorization: "Bearer secret-read-token-123" },
      }),
    );
    expect(badDate.status).toBe(400);
  });

  it("returns 200 JSON and CSV with Cache-Control: no-store for authorized callers", async () => {
    const jsonRes = await GET(
      new Request("https://app.test/api/analytics/summary?from=2026-10-25&to=2026-10-25", {
        headers: { Authorization: "Bearer secret-read-token-123" },
      }),
    );
    expect(jsonRes.status).toBe(200);
    expect(jsonRes.headers.get("Cache-Control")).toBe("no-store");
    const jsonBody = await jsonRes.json();
    expect(jsonBody.primary.totals.chat_started).toBe(3);

    const csvRes = await GET(
      new Request(
        "https://app.test/api/analytics/summary?from=2026-10-25&to=2026-10-25&format=csv",
        {
          headers: { Authorization: "Bearer secret-read-token-123" },
        },
      ),
    );
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get("Cache-Control")).toBe("no-store");
    expect(csvRes.headers.get("Content-Type")).toContain("text/csv");
    const csvText = await csvRes.text();
    expect(csvText).toContain("source,timezone,date,window_start_utc,window_end_utc,metric,placement,count");
    expect(csvText).toContain("live_total,Australia/Sydney");
    expect(csvText).toContain("live_total,Asia/Kolkata");
  });

  it("returns structured 503 JSON with Cache-Control: no-store when storage read fails", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.getAnalyticsSummary.mockRejectedValueOnce(new Error("upstash read timeout"));

    const res = await GET(
      new Request("https://app.test/api/analytics/summary?from=2026-10-25&to=2026-10-25", {
        headers: { Authorization: "Bearer secret-read-token-123" },
      }),
    );
    expect(res.status).toBe(503);
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ error: "storage_unavailable" });
    errSpy.mockRestore();
  });
});
