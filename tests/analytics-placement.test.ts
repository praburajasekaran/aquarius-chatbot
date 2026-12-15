import { createHash } from "node:crypto";
import { render } from "@react-email/render";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const kvMocks = vi.hoisted(() => {
  const store = new Map<string, { value: unknown; ex?: number }>();
  return {
    store,
    set: vi.fn(
      async (key: string, value: unknown, opts?: { ex?: number; nx?: boolean }) => {
        if (opts?.nx && store.has(key)) return null;
        store.set(key, { value, ex: opts?.ex });
        return "OK";
      },
    ),
    get: vi.fn(async (key: string) => store.get(key)?.value ?? null),
  };
});

const leadSourceMocks = vi.hoisted(() => ({
  getLeadSourceUrl: vi.fn(),
}));

const resendMocks = vi.hoisted(() => ({
  send: vi.fn(),
}));

vi.mock("@/lib/kv", () => ({
  redis: {
    set: kvMocks.set,
    get: kvMocks.get,
  },
}));

vi.mock("@/lib/lead-source", () => ({
  getLeadSourceUrl: leadSourceMocks.getLeadSourceUrl,
}));

vi.mock("resend", () => ({
  Resend: class {
    emails = { send: resendMocks.send };
  },
}));

import {
  classifyPlacement,
  createCalendlyAttributionToken,
  getPlacementByAttributionToken,
  getSessionPlacement,
  isCalendlyAttributionToken,
  persistSessionPlacement,
  resolveSessionPlacement,
} from "@/lib/analytics/placement";
import { sendClientInquiryEmail } from "@/lib/resend";

describe("analytics placement classification and opaque attribution", () => {
  beforeEach(() => {
    kvMocks.store.clear();
    vi.clearAllMocks();
    vi.stubEnv("VERCEL_ENV", "production");
    leadSourceMocks.getLeadSourceUrl.mockResolvedValue(null);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("classifies both Aquarius placements, other main-site paths, external URLs, and invalid inputs", () => {
    // Source: AQC2-2 approved placement enum specification
    expect(classifyPlacement("https://aquariuscriminaldefence.com.au/bail-applications?gclid=123")).toBe(
      "criminal_defence",
    );
    expect(classifyPlacement("https://www.aquariuscriminaldefence.com.au/")).toBe(
      "criminal_defence",
    );
    expect(
      classifyPlacement("https://aquariuslawyers.com.au/our-services/criminal-law-service/"),
    ).toBe("main_site_criminal");
    expect(
      classifyPlacement("https://www.aquariuslawyers.com.au/our-services/criminal-law-service?utm_source=google"),
    ).toBe("main_site_criminal");
    expect(classifyPlacement("https://aquariuslawyers.com.au/our-services/family-law/")).toBe(
      "main_site_other",
    );
    expect(classifyPlacement("https://example.org/referral?ref=abc")).toBe("other");
    expect(classifyPlacement(null)).toBe("unknown");
    expect(classifyPlacement("")).toBe("unknown");
    expect(classifyPlacement("not-a-url")).toBe("unknown");
    expect(classifyPlacement("javascript:alert(1)")).toBe("unknown");
  });

  it("persists 30-day hashed session and opaque attribution lookups without storing raw session IDs or URLs", async () => {
    const rawSessionId = "sess_raw_secret_12345";
    await persistSessionPlacement(rawSessionId, "criminal_defence");

    const keys = [...kvMocks.store.keys()];
    expect(keys).toHaveLength(2);
    for (const key of keys) {
      expect(key).not.toContain(rawSessionId);
      expect(kvMocks.store.get(key)?.ex).toBe(30 * 24 * 60 * 60);
      expect(kvMocks.store.get(key)?.value).toBe("criminal_defence");
    }

    const expectedSessionHash = createHash("sha256")
      .update(rawSessionId)
      .digest("hex");
    expect(keys).toContain(
      `analytics:v1:production:session-placement:${expectedSessionHash}`,
    );
    const expectedAttrToken = `attr_${createHash("sha256")
      .update(`calendly-placement-v1:${rawSessionId}`)
      .digest("hex")
      .slice(0, 32)}`;
    const token = createCalendlyAttributionToken(rawSessionId);
    expect(token).toBe(expectedAttrToken);
    expect(isCalendlyAttributionToken(token)).toBe(true);
    expect(token).not.toContain(rawSessionId);
    expect(keys).toContain(`analytics:v1:production:attr-placement:${expectedAttrToken}`);

    expect(await getSessionPlacement(rawSessionId)).toBe("criminal_defence");
    expect(await getPlacementByAttributionToken(token)).toBe("criminal_defence");
    expect(await getPlacementByAttributionToken("not-a-token")).toBeNull();
  });

  it("falls back to ephemeral lead-source URL when 30-day lookup is empty and fails open on Redis error", async () => {
    leadSourceMocks.getLeadSourceUrl.mockResolvedValueOnce(
      "https://aquariuslawyers.com.au/our-services/criminal-law-service/",
    );
    expect(await resolveSessionPlacement("sess_fallback")).toBe("main_site_criminal");

    kvMocks.get.mockRejectedValueOnce(new Error("redis down"));
    leadSourceMocks.getLeadSourceUrl.mockRejectedValueOnce(new Error("redis down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(await resolveSessionPlacement("sess_err")).toBe("unknown");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("uses purpose-scoped opaque utm_content in sendClientInquiryEmail and never exposes raw sessionId in Calendly URL", async () => {
    // Source: first-mate non-PII directive 2a84b52f-862a-4e0f-988a-7a1a753ea396
    vi.stubEnv("RESEND_FROM_EMAIL", "Aquarius <noreply@aquariuslawyers.com.au>");
    vi.stubEnv("NEXT_PUBLIC_URL", "https://chat.aquarius.test");
    vi.stubEnv("CALENDLY_BOOKING_URL", "https://calendly.com/aquarius/strategy");
    resendMocks.send.mockResolvedValueOnce({ data: { id: "em_1" }, error: null });

    const rawSessionId = "sess_private_98765";
    await sendClientInquiryEmail({
      sessionId: rawSessionId,
      clientName: "Taylor Smith",
      clientEmail: "taylor@example.com",
      matterDescription: "Traffic charge",
      urgency: "non-urgent",
      displayPrice: "$726",
    });

    expect(resendMocks.send).toHaveBeenCalledTimes(1);
    const sentPayload = resendMocks.send.mock.calls[0][0];
    const html = await render(sentPayload.react);
    const match = /href="(https:\/\/calendly\.com\/aquarius\/strategy[^"]+)"/.exec(html);
    expect(match).not.toBeNull();
    const calendlyPrefillUrl = match![1].replaceAll("&amp;", "&");
    const parsed = new URL(calendlyPrefillUrl);
    const utmContent = parsed.searchParams.get("utm_content");

    expect(utmContent).toBe(createCalendlyAttributionToken(rawSessionId));
    expect(isCalendlyAttributionToken(utmContent)).toBe(true);
    expect(calendlyPrefillUrl).not.toContain(rawSessionId);
  });
});
