import { put } from "@vercel/blob";
import { NextResponse } from "next/server";
import { verifyBearerToken } from "@/lib/analytics/auth";
import { getAnalyticsEnvironment } from "@/lib/analytics/placement";
import {
  getAnalyticsSummary,
  getPreviousCompletedSydneyMonth,
} from "@/lib/analytics/reporting";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function GET(request: Request) {
  const auth = verifyBearerToken(
    request.headers.get("authorization"),
    process.env.CRON_SECRET,
  );
  if (auth === "misconfigured") {
    return NextResponse.json(
      { error: "server_misconfigured" },
      { status: 500 },
    );
  }
  if (auth === "unauthorized") {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  const env = getAnalyticsEnvironment();
  const now = new Date();
  const { month, from, to } = getPreviousCompletedSydneyMonth(now);

  const summary = await getAnalyticsSummary({
    from,
    to,
    preset: "last_month",
    includeBackfill: false,
    env,
    now,
  });

  const pathname = `analytics-archive/${env}/${month}.json`;
  const payload = JSON.stringify(
    {
      schemaVersion: 1,
      archivedAtUtc: now.toISOString(),
      month,
      environment: env,
      primary: summary.primary,
      companionIst: summary.companionIst,
    },
    null,
    2,
  );

  const blob = await put(pathname, payload, {
    access: "private",
    contentType: "application/json",
    addRandomSuffix: false,
    allowOverwrite: true,
  });

  return NextResponse.json({
    status: "ok",
    environment: env,
    month,
    pathname: blob.pathname ?? pathname,
    totals: summary.primary.totals,
  });
}
