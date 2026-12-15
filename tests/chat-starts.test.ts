import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "@/lib/tools";

const { starts, meta, kv, evalFn, setFn, getFn } = vi.hoisted(() => {
  const starts = new Map<string, number>();
  const meta = new Map<string, string>();
  const kv = new Map<string, unknown>();
  return {
    starts,
    meta,
    kv,
    evalFn: vi.fn(async (script: string, keys: string[], args: string[]) => {
      const [zsetKey, metaKey] = keys;
      const [scoreStr, member, metaJson] = args;
      const usesZaddNx = /redis\.call\(\s*['"]ZADD['"]\s*,\s*KEYS\[1\]\s*,\s*['"]NX['"]\s*,\s*ARGV\[1\]\s*,\s*ARGV\[2\]\s*\)/.test(
        script,
      );
      const usesConditionalHset = /if\s+added\s*==\s*1\s+then[\s\S]*redis\.call\(\s*['"]HSET['"]\s*,\s*KEYS\[2\]\s*,\s*ARGV\[2\]\s*,\s*ARGV\[3\]\s*\)[\s\S]*end/.test(
        script,
      );
      const usesAnyHset = /redis\.call\(\s*['"]HSET['"]/.test(script);

      const id = `${zsetKey}:${member}`;
      const existed = starts.has(id);
      if (usesZaddNx && existed) return 0;
      starts.set(id, Number(scoreStr));
      const added = existed ? 0 : 1;
      if (usesConditionalHset ? added === 1 : usesAnyHset) {
        meta.set(`${metaKey}:${member}`, metaJson);
      }
      return usesZaddNx ? 1 : added;
    }),
    setFn: vi.fn(async (key: string, value: unknown) => {
      kv.set(key, value);
      return "OK";
    }),
    getFn: vi.fn(async (key: string) => kv.get(key) ?? null),
  };
});

vi.mock("@/lib/kv", () => ({
  redis: { eval: evalFn, set: setFn, get: getFn },
}));

vi.mock("@/lib/ops-events", () => ({
  logOpsEventSoon: vi.fn(),
}));

import { recordChatStart } from "@/lib/chat-starts";

const firstMessage: ChatMessage[] = [
  { id: "u1", role: "user", parts: [{ type: "text", text: "I need bail advice" }] },
];

describe("chat starts", () => {
  beforeEach(() => {
    starts.clear();
    meta.clear();
    kv.clear();
    vi.clearAllMocks();
    vi.stubEnv("VERCEL_ENV", "production");
    vi.spyOn(Date, "now").mockReturnValue(1792490400000);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it("counts concurrent first-message requests once, preserves the first timestamp, and stores placement enum", async () => {
    expect(
      await Promise.all([
        recordChatStart(
          "s_one",
          firstMessage,
          "https://aquariuscriminaldefence.com.au/bail-help",
        ),
        recordChatStart(
          "s_one",
          firstMessage,
          "https://aquariuslawyers.com.au/other",
        ),
      ]),
    ).toEqual([true, false]);
    vi.mocked(Date.now).mockReturnValue(1792490500000);
    expect(await recordChatStart("s_one", firstMessage)).toBe(false);
    expect([...starts.values()]).toEqual([1792490400000]);

    const member = createHash("sha256").update("s_one").digest("hex");
    expect(
      meta.get(`analytics:chat-starts:production:meta:${member}`),
    ).toBe(JSON.stringify({ p: "criminal_defence" }));
  });

  it("counts a new conversation separately", async () => {
    expect(await recordChatStart("s_one", firstMessage)).toBe(true);
    expect(await recordChatStart("s_two", firstMessage)).toBe(true);
    expect(starts.size).toBe(2);
  });

  it("ignores opens, blank text, missing sessions, and resumed conversations", async () => {
    expect(await recordChatStart("s_empty", [])).toBe(false);
    expect(await recordChatStart(undefined, firstMessage)).toBe(false);
    expect(
      await recordChatStart("s_blank", [
        { id: "u1", role: "user", parts: [{ type: "text", text: "  " }] },
      ]),
    ).toBe(false);
    expect(
      await recordChatStart("s_resumed", [
        ...firstMessage,
        { id: "u2", role: "user", parts: [{ type: "text", text: "What does it cost?" }] },
      ]),
    ).toBe(false);
    expect(starts.size).toBe(0);
  });

  it("keeps preview and development counts out of production", async () => {
    await recordChatStart("s_one", firstMessage);
    vi.stubEnv("VERCEL_ENV", "preview");
    expect(await recordChatStart("s_one", firstMessage)).toBe(true);
    vi.stubEnv("VERCEL_ENV", undefined);
    expect(await recordChatStart("s_one", firstMessage)).toBe(true);
    expect([...starts.keys()].map((key) => key.split(":")[2])).toEqual([
      "production",
      "preview",
      "development",
    ]);
  });

  it("does not stop a chat when Redis is unavailable", async () => {
    const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
    evalFn.mockRejectedValueOnce(new Error("Redis unavailable"));
    expect(await recordChatStart("s_one", firstMessage)).toBe(false);
    expect(warning).toHaveBeenCalledOnce();
    expect(await recordChatStart("s_one", firstMessage)).toBe(true);
  });
});
