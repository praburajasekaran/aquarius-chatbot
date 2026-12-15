import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redisMocks = vi.hoisted(() => {
  const zsets = new Map<string, Array<{ member: string; score: number }>>();
  const hashes = new Map<string, Record<string, string>>();
  const kv = new Map<string, unknown>();

  return {
    zsets,
    hashes,
    kv,
    zrange: vi.fn(
      async (key: string, min: number, max: number) => {
        const items = (zsets.get(key) ?? [])
          .filter((item) => item.score >= min && item.score <= max)
          .sort((a, b) => a.score - b.score);
        const flat: (string | number)[] = [];
        for (const item of items) {
          flat.push(item.member, item.score);
        }
        return flat;
      },
    ),
    hmget: vi.fn(async (key: string, ...fields: string[]) => {
      const h = hashes.get(key) ?? {};
      const out: Record<string, string | null> = {};
      for (const f of fields) {
        out[f] = f in h ? h[f] : null;
      }
      return out;
    }),
    get: vi.fn(async (key: string) => kv.get(key) ?? null),
  };
});

vi.mock("@/lib/kv", () => ({
  redis: {
    zrange: redisMocks.zrange,
    hmget: redisMocks.hmget,
    get: redisMocks.get,
  },
}));

import {
  COMPANION_TIMEZONE,
  formatSummaryAsCsv,
  getAnalyticsSummary,
  getLocalDateBoundsUtc,
  getPreviousCompletedSydneyMonth,
  manualBackfillKey,
  PRIMARY_TIMEZONE,
  resolveDateRange,
} from "@/lib/analytics/reporting";

describe("DST-aware Sydney primary + IST companion analytics reporting", () => {
  beforeEach(() => {
    redisMocks.zsets.clear();
    redisMocks.hashes.clear();
    redisMocks.kv.clear();
    vi.clearAllMocks();
    vi.stubEnv("VERCEL_ENV", "production");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("computes exact half-open UTC bounds across Sydney DST spring-forward (23h) and fall-back (25h) and IST (+05:30)", () => {
    // Source: AQC2-2 approved plan — DST-aware Australia/Sydney primary + Asia/Kolkata IST companion
    // 2026-10-04: Australia/Sydney springs forward from AEST (+10) to AEDT (+11) -> 23-hour day
    const springForward = getLocalDateBoundsUtc("2026-10-04", "2026-10-04", PRIMARY_TIMEZONE);
    expect(springForward.startUtcIso).toBe("2026-10-03T14:00:00.000Z");
    expect(springForward.endUtcIso).toBe("2026-10-04T13:00:00.000Z");
    expect(springForward.endUtcMs - springForward.startUtcMs).toBe(23 * 60 * 60 * 1000);

    // 2027-04-04: Australia/Sydney falls back from AEDT (+11) to AEST (+10) -> 25-hour day
    const fallBack = getLocalDateBoundsUtc("2027-04-04", "2027-04-04", PRIMARY_TIMEZONE);
    expect(fallBack.startUtcIso).toBe("2027-04-03T13:00:00.000Z");
    expect(fallBack.endUtcIso).toBe("2027-04-04T14:00:00.000Z");
    expect(fallBack.endUtcMs - fallBack.startUtcMs).toBe(25 * 60 * 60 * 1000);

    // 2026-10-25 in AEDT (+11:00) vs IST (+05:30): exact 5.5h day-boundary offset
    const sydDay = getLocalDateBoundsUtc("2026-10-25", "2026-10-25", PRIMARY_TIMEZONE);
    const istDay = getLocalDateBoundsUtc("2026-10-25", "2026-10-25", COMPANION_TIMEZONE);
    expect(sydDay.startUtcIso).toBe("2026-10-24T13:00:00.000Z");
    expect(istDay.startUtcIso).toBe("2026-10-24T18:30:00.000Z");
    expect(istDay.startUtcMs - sydDay.startUtcMs).toBe(5.5 * 60 * 60 * 1000);
  });

  it("reads pre-deploy PR #118 chat starts as legacy_unsplit, splits Sydney vs IST day boundaries, and keeps manual_backfill separate", async () => {
    // 2026-10-24T15:00:00.000Z is 2026-10-25 02:00 AEDT (Sydney Oct 25) and 2026-10-24 20:30 IST (IST Oct 24)
    const boundaryTs = Date.parse("2026-10-24T15:00:00.000Z");
    // 2026-10-25T05:00:00.000Z is 2026-10-25 16:00 AEDT (Sydney Oct 25) and 2026-10-25 10:30 IST (IST Oct 25)
    const bothOct25Ts = Date.parse("2026-10-25T05:00:00.000Z");

    redisMocks.zsets.set("analytics:chat-starts:production", [
      { member: "a".repeat(64), score: boundaryTs }, // legacy PR #118 row (no :meta)
      { member: "b".repeat(64), score: bothOct25Ts },
    ]);
    redisMocks.hashes.set("analytics:chat-starts:production:meta", {
      ["b".repeat(64)]: JSON.stringify({ p: "criminal_defence" }),
    });
    redisMocks.zsets.set("analytics:v1:production:enquiry_referred", [
      { member: "b".repeat(64), score: bothOct25Ts + 1000 },
    ]);
    redisMocks.hashes.set("analytics:v1:production:enquiry_referred:meta", {
      ["b".repeat(64)]: JSON.stringify({ p: "main_site_criminal", u: "urgent" }),
    });

    redisMocks.kv.set(
      manualBackfillKey("production"),
      JSON.stringify({
        source: "manual_backfill",
        window: {
          from: "2026-10-25",
          to: "2026-12-14",
          timeZone: "Australia/Sydney",
        },
        counts: {
          chat_started: 120,
          enquiry_referred: 45,
          payment_completed: 18,
          appointment_booked: 14,
        },
        provenance: "External Calendly/Zapier/Vercel export",
      }),
    );

    const summary = await getAnalyticsSummary({
      from: "2026-10-25",
      to: "2026-10-25",
      preset: null,
      now: new Date("2026-10-26T00:00:00.000Z"),
    });

    // Sydney Oct 25 includes both chat starts (1 legacy_unsplit + 1 criminal_defence)
    expect(summary.primary.totals.chat_started).toBe(2);
    expect(summary.primary.byPlacement.legacy_unsplit.chat_started).toBe(1);
    expect(summary.primary.byPlacement.criminal_defence.chat_started).toBe(1);
    expect(summary.primary.totals.enquiry_referred).toBe(1);
    expect(summary.primary.byUrgency.enquiry_referred.urgent).toBe(1);

    // IST Oct 25 excludes the 15:00Z event (which was Oct 24 20:30 IST)
    expect(summary.companionIst.totals.chat_started).toBe(1);
    expect(summary.companionIst.byPlacement.legacy_unsplit.chat_started).toBe(0);
    expect(summary.companionIst.byPlacement.criminal_defence.chat_started).toBe(1);

    // Backfill is returned separately and NEVER merged into live totals
    expect(summary.backfill?.source).toBe("manual_backfill");
    expect(summary.backfill?.counts.chat_started).toBe(120);

    // Zero hashes in JSON or CSV output
    const jsonText = JSON.stringify(summary);
    const csvText = formatSummaryAsCsv(summary);
    expect(jsonText).not.toContain("a".repeat(64));
    expect(jsonText).not.toContain("b".repeat(64));
    expect(csvText).not.toContain("a".repeat(64));
    expect(csvText).toContain("manual_backfill,Australia/Sydney,2026-10-25..2026-12-14");
    expect(csvText).toContain("live,Australia/Sydney,2026-10-25");
  });

  it("rejects malformed or extra-field manual_backfill snapshots (strict zero-PII schema)", async () => {
    redisMocks.kv.set(
      manualBackfillKey("production"),
      JSON.stringify({
        source: "manual_backfill",
        window: { from: "2026-10-25", to: "2026-12-14", timeZone: "Australia/Sydney" },
        counts: { chat_started: 10 },
        clientEmail: "leak@example.com",
      }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const summary = await getAnalyticsSummary({
      from: "2026-10-25",
      to: "2026-10-25",
      preset: null,
    });
    expect(summary.backfill).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("validates date ranges in O(1) including huge spans and computes previous completed Sydney month", () => {
    expect(resolveDateRange({ from: "2026-02-30", to: "2026-03-01" }).ok).toBe(false);
    expect(resolveDateRange({ from: "2026-10-10", to: "2026-10-01" }).ok).toBe(false);
    expect(resolveDateRange({ preset: "unknown_preset" }).ok).toBe(false);
    expect(resolveDateRange({ from: "0100-01-01", to: "9999-12-31" }).ok).toBe(false);

    const prev = getPreviousCompletedSydneyMonth(new Date("2026-11-01T01:00:00.000Z"));
    expect(prev).toEqual({
      month: "2026-10",
      from: "2026-10-01",
      to: "2026-10-31",
    });
  });
});
