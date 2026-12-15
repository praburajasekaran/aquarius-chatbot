import { createHash, timingSafeEqual } from "node:crypto";

export function verifyBearerToken(
  authHeader: string | null,
  expectedToken: string | undefined,
): "ok" | "misconfigured" | "unauthorized" {
  const expected = expectedToken?.trim();
  if (!expected) return "misconfigured";
  if (!authHeader) return "unauthorized";

  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) return "unauthorized";
  const provided = match[1].trim();
  if (!provided) return "unauthorized";

  // Compare fixed-length SHA-256 digests with timingSafeEqual to avoid length or timing leaks.
  const expectedDigest = createHash("sha256").update(expected).digest();
  const providedDigest = createHash("sha256").update(provided).digest();
  return timingSafeEqual(expectedDigest, providedDigest) ? "ok" : "unauthorized";
}
