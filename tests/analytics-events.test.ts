import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redisMocks = vi.hoisted(() => {
  const zsets = new Map<string, Map<string, number>>();
  const hashes = new Map<string, Map<string, string>>();
  const kv = new Map<string, unknown>();

  const evalFn = vi.fn(
    async (script: string, keys: string[], args: string[]) => {
      const [zsetKey, metaKey] = keys;
      const [scoreStr, member, metaJson] = args;
      const usesZaddNx = /redis\.call\(\s*['"]ZADD['"]\s*,\s*KEYS\[1\]\s*,\s*['"]NX['"]\s*,\s*ARGV\[1\]\s*,\s*ARGV\[2\]\s*\)/.test(
        script,
      );
      const usesConditionalHset = /if\s+added\s*==\s*1\s+then[\s\S]*redis\.call\(\s*['"]HSET['"]\s*,\s*KEYS\[2\]\s*,\s*ARGV\[2\]\s*,\s*ARGV\[3\]\s*\)[\s\S]*end/.test(
        script,
      );
      const usesAnyHset = /redis\.call\(\s*['"]HSET['"]/.test(script);

      let zset = zsets.get(zsetKey);
      if (!zset) {
        zset = new Map();
        zsets.set(zsetKey, zset);
      }
      const existed = zset.has(member);
      if (usesZaddNx && existed) {
        return 0;
      }
      zset.set(member, Number(scoreStr));
      const added = existed ? 0 : 1;

      if (usesConditionalHset ? added === 1 : usesAnyHset) {
        let hash = hashes.get(metaKey);
        if (!hash) {
          hash = new Map();
          hashes.set(metaKey, hash);
        }
        hash.set(member, metaJson);
      }
      return usesZaddNx ? 1 : added;
    },
  );

  const setFn = vi.fn(
    async (key: string, value: unknown, opts?: { nx?: boolean; ex?: number }) => {
      if (opts?.nx && kv.has(key)) return null;
      kv.set(key, value);
      return "OK";
    },
  );

  const getFn = vi.fn(async (key: string) => kv.get(key) ?? null);

  return { zsets, hashes, kv, evalFn, setFn, getFn };
});

const opsMocks = vi.hoisted(() => ({
  logOpsEventSoon: vi.fn(),
}));

const leadSourceMocks = vi.hoisted(() => ({
  getLeadSourceUrl: vi.fn(),
}));

vi.mock("@/lib/kv", () => ({
  redis: {
    eval: redisMocks.evalFn,
    set: redisMocks.setFn,
    get: redisMocks.getFn,
  },
}));

vi.mock("@/lib/ops-events", () => ({
  logOpsEventSoon: opsMocks.logOpsEventSoon,
}));

vi.mock("@/lib/lead-source", () => ({
  getLeadSourceUrl: leadSourceMocks.getLeadSourceUrl,
}));

import {
  analyticsMetaKey,
  analyticsSetKey,
  recordAppointmentBookedEvent,
  recordChatStartedEvent,
  recordEnquiryReferredEvent,
  recordPaymentCompletedEvent,
} from "@/lib/analytics/events";
import { createCalendlyAttributionToken } from "@/lib/analytics/placement";

describe("durable zero-PII analytics event writers", () => {
  beforeEach(() => {
    redisMocks.zsets.clear();
    redisMocks.hashes.clear();
    redisMocks.kv.clear();
    vi.clearAllMocks();
    vi.stubEnv("VERCEL_ENV", "production");
    leadSourceMocks.getLeadSourceUrl.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("atomically deduplicates concurrent chat_started, enquiry_referred, payment_completed, and appointment_booked writes", async () => {
    // Source: AQC2-2 approved plan — four server-side events with atomic SHA-256 deduplication
    const sessionId = "sess_concurrent_01";
    const inviteeUri = "https://api.calendly.com/invitees/inv-abc-123";
    const t0 = 1793000000000;

    const chatResults = await Promise.all([
      recordChatStartedEvent({
        sessionId,
        leadSourceUrl: "https://aquariuscriminaldefence.com.au/assault-charges?name=John+Doe",
        timestampMs: t0,
      }),
      recordChatStartedEvent({
        sessionId,
        leadSourceUrl: "https://aquariuslawyers.com.au/other",
        timestampMs: t0 + 5000,
      }),
    ]);
    expect(chatResults).toEqual([true, false]);

    const enquiryResults = await Promise.all([
      recordEnquiryReferredEvent({
        sessionId,
        urgency: "urgent",
        timestampMs: t0 + 1000,
      }),
      recordEnquiryReferredEvent({
        sessionId,
        urgency: "non-urgent",
        timestampMs: t0 + 2000,
      }),
    ]);
    expect(enquiryResults).toEqual([true, false]);

    const paidResults = await Promise.all([
      recordPaymentCompletedEvent({
        sessionId,
        urgency: "urgent",
        timestampMs: t0 + 3000,
      }),
      recordPaymentCompletedEvent({
        sessionId,
        urgency: "urgent",
        timestampMs: t0 + 4000,
      }),
    ]);
    expect(paidResults).toEqual([true, false]);

    const opaqueToken = createCalendlyAttributionToken(sessionId);
    const bookedResults = await Promise.all([
      recordAppointmentBookedEvent({
        inviteeUri,
        utmContent: opaqueToken,
        timestampMs: t0 + 5000,
      }),
      recordAppointmentBookedEvent({
        inviteeUri,
        utmContent: opaqueToken,
        timestampMs: t0 + 6000,
      }),
    ]);
    expect(bookedResults).toEqual([true, false]);

    // Verify PR #118 key preserved for chat_started and v1 keys for new metrics
    expect(analyticsSetKey("chat_started")).toBe("analytics:chat-starts:production");
    expect(analyticsSetKey("enquiry_referred")).toBe("analytics:v1:production:enquiry_referred");
    expect(analyticsSetKey("payment_completed")).toBe("analytics:v1:production:payment_completed");
    expect(analyticsSetKey("appointment_booked")).toBe("analytics:v1:production:appointment_booked");

    const sessionHash = createHash("sha256").update(sessionId).digest("hex");
    const inviteeHash = createHash("sha256").update(inviteeUri).digest("hex");

    expect(redisMocks.zsets.get("analytics:chat-starts:production")?.get(sessionHash)).toBe(t0);
    expect(
      JSON.parse(redisMocks.hashes.get(analyticsMetaKey("chat_started"))?.get(sessionHash) ?? "{}"),
    ).toEqual({ p: "criminal_defence" });
    expect(
      JSON.parse(
        redisMocks.hashes.get(analyticsMetaKey("enquiry_referred"))?.get(sessionHash) ?? "{}",
      ),
    ).toEqual({ p: "criminal_defence", u: "urgent" });
    expect(
      JSON.parse(
        redisMocks.hashes.get(analyticsMetaKey("payment_completed"))?.get(sessionHash) ?? "{}",
      ),
    ).toEqual({ p: "criminal_defence", u: "urgent" });
    expect(
      JSON.parse(
        redisMocks.hashes.get(analyticsMetaKey("appointment_booked"))?.get(inviteeHash) ?? "{}",
      ),
    ).toEqual({ p: "criminal_defence" });

    // Zero-PII invariant: no raw sessionId, invitee URI, URL, or query params in any persisted key or value
    const serializedStore = JSON.stringify({
      zsets: [...redisMocks.zsets.entries()].map(([k, m]) => [k, [...m.entries()]]),
      hashes: [...redisMocks.hashes.entries()].map(([k, m]) => [k, [...m.entries()]]),
      kv: [...redisMocks.kv.entries()],
    });
    expect(serializedStore).not.toContain(sessionId);
    expect(serializedStore).not.toContain(inviteeUri);
    expect(serializedStore).not.toContain("aquariuscriminaldefence.com.au");
    expect(serializedStore).not.toContain("John");
  });

  it("isolates production, preview, and development namespaces", async () => {
    vi.stubEnv("VERCEL_ENV", "production");
    expect(await recordEnquiryReferredEvent({ sessionId: "s1", urgency: "non-urgent" })).toBe(true);

    vi.stubEnv("VERCEL_ENV", "preview");
    expect(await recordEnquiryReferredEvent({ sessionId: "s1", urgency: "non-urgent" })).toBe(true);

    vi.stubEnv("VERCEL_ENV", "");
    expect(await recordEnquiryReferredEvent({ sessionId: "s1", urgency: "non-urgent" })).toBe(true);

    expect([...redisMocks.zsets.keys()]).toEqual([
      "analytics:v1:production:enquiry_referred",
      "analytics:v1:preview:enquiry_referred",
      "analytics:v1:development:enquiry_referred",
    ]);
  });

  it("fails open and logs an ops-events warning when Redis throws", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    redisMocks.evalFn.mockRejectedValueOnce(new Error("upstash timeout"));

    const ok = await recordPaymentCompletedEvent({
      sessionId: "sess_outage",
      urgency: "urgent",
    });

    expect(ok).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
    expect(opsMocks.logOpsEventSoon).toHaveBeenCalledWith(
      expect.objectContaining({
        severity: "warning",
        event: "analytics_write_failed",
        area: "analytics",
        metadata: { metric: "payment_completed", env: "production" },
      }),
    );
    warn.mockRestore();
  });

  it("records appointment_booked as unknown when utm_content is absent", async () => {
    const ok = await recordAppointmentBookedEvent({
      inviteeUri: "https://api.calendly.com/invitees/inv-no-utm",
      utmContent: null,
      timestampMs: 1793000100000,
    });
    expect(ok).toBe(true);

    const hash = createHash("sha256")
      .update("https://api.calendly.com/invitees/inv-no-utm")
      .digest("hex");
    expect(
      JSON.parse(redisMocks.hashes.get(analyticsMetaKey("appointment_booked"))?.get(hash) ?? "{}"),
    ).toEqual({ p: "unknown" });
  });
});
