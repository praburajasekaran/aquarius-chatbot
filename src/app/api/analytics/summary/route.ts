import { NextResponse } from "next/server";
import { verifyBearerToken } from "@/lib/analytics/auth";
import {
  formatSummaryAsCsv,
  getAnalyticsSummary,
  resolveDateRange,
} from "@/lib/analytics/reporting";
import { analyticsSummaryLimiter } from "@/lib/rate-limit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE_HEADERS = {
  "Cache-Control": "no-store",
} as const;

export async function GET(request: Request) {
  const ip =
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";

  let limitOk = true;
  try {
    const result = await analyticsSummaryLimiter.limit(ip);
    limitOk = result.success;
  } catch (err) {
    console.warn("[analytics-summary] rate limiter unavailable, failing open", {
      event: "analytics_summary_ratelimit_unavailable",
      err: err instanceof Error ? err.message : String(err),
    });
  }

  if (!limitOk) {
    return NextResponse.json(
      { error: "rate_limited" },
      { status: 429, headers: NO_STORE_HEADERS },
    );
  }

  const auth = verifyBearerToken(
    request.headers.get("authorization"),
    process.env.ANALYTICS_READ_TOKEN,
  );
  if (auth === "misconfigured") {
    console.error("[analytics-summary] ANALYTICS_READ_TOKEN not set", {
      event: "analytics_summary_config_missing",
    });
    return NextResponse.json(
      { error: "server_misconfigured" },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
  if (auth === "unauthorized") {
    return NextResponse.json(
      { error: "unauthorized" },
      { status: 401, headers: NO_STORE_HEADERS },
    );
  }

  const url = new URL(request.url);
  const format = (url.searchParams.get("format") ?? "json").toLowerCase();
  if (format !== "json" && format !== "csv") {
    return NextResponse.json(
      { error: "invalid_format", message: "format must be 'json' or 'csv'." },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const range = resolveDateRange({
    from: url.searchParams.get("from"),
    to: url.searchParams.get("to"),
    preset: url.searchParams.get("preset"),
  });
  if (!range.ok) {
    return NextResponse.json(
      { error: "invalid_range", message: range.error },
      { status: 400, headers: NO_STORE_HEADERS },
    );
  }

  const includeBackfillParam = url.searchParams.get("includeBackfill");
  const includeBackfill = includeBackfillParam !== "false";

  let summary;
  try {
    summary = await getAnalyticsSummary({
      from: range.from,
      to: range.to,
      preset: range.preset,
      includeBackfill,
    });
  } catch (err) {
    console.error("[analytics-summary] storage read failed", {
      event: "analytics_summary_storage_failed",
      err: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: "storage_unavailable" },
      { status: 503, headers: NO_STORE_HEADERS },
    );
  }

  if (format === "csv") {
    const csv = formatSummaryAsCsv(summary);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        ...NO_STORE_HEADERS,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="ask-banjo-analytics-${range.from}-to-${range.to}.csv"`,
      },
    });
  }

  return NextResponse.json(summary, {
    status: 200,
    headers: NO_STORE_HEADERS,
  });
}
