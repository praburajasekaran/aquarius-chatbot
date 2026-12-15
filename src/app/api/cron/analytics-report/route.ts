import { NextResponse } from "next/server";
import { redis } from "@/lib/kv";
import { sendAndLog } from "@/lib/resend";
import { validateEmail } from "@/lib/validators";
import { verifyBearerToken } from "@/lib/analytics/auth";
import { getAnalyticsEnvironment } from "@/lib/analytics/placement";
import {
  addDaysToIsoDate,
  getAnalyticsSummary,
  getLocalDateString,
  PRIMARY_TIMEZONE,
} from "@/lib/analytics/reporting";
import AnalyticsReportEmail from "@/lib/email/templates/analytics-report";

export const runtime = "nodejs";
export const maxDuration = 30;

const WEEKLY_SEND_GUARD_TTL_SECONDS = 14 * 24 * 60 * 60;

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
  const todaySydney = getLocalDateString(now.getTime(), PRIMARY_TIMEZONE);
  const to = addDaysToIsoDate(todaySydney, -1);
  const from = addDaysToIsoDate(to, -6);

  // Delivery stays disabled by default until an explicitly authorized internal
  // recipient is verified and ANALYTICS_REPORT_DELIVERY_ENABLED=true is set.
  if (process.env.ANALYTICS_REPORT_DELIVERY_ENABLED !== "true") {
    return NextResponse.json({
      status: "disabled",
      reason: "delivery_disabled",
      environment: env,
      window: { from, to },
    });
  }

  const fromEmail = process.env.RESEND_FROM_EMAIL?.trim();
  const toEmail = process.env.ANALYTICS_REPORT_EMAIL?.trim();
  if (!fromEmail || !toEmail || !validateEmail(toEmail)) {
    console.error(
      "[analytics-report] RESEND_FROM_EMAIL or valid ANALYTICS_REPORT_EMAIL missing",
      { event: "analytics_report_email_config_missing", env },
    );
    return NextResponse.json(
      { error: "email_configuration_missing" },
      { status: 500 },
    );
  }

  const dedupeKey = `analytics:v1:${env}:weekly-report-sent:${from}:${to}`;
  let claimed: string | null;
  try {
    claimed = await redis.set(dedupeKey, now.toISOString(), {
      nx: true,
      ex: WEEKLY_SEND_GUARD_TTL_SECONDS,
    });
  } catch (err) {
    console.error("[analytics-report] dedupe lock failed — failing closed", {
      event: "analytics_report_dedupe_failed",
      env,
      err: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: "storage_unavailable" },
      { status: 503 },
    );
  }

  if (claimed !== "OK") {
    return NextResponse.json({
      status: "skipped",
      reason: "already_sent_for_window",
      environment: env,
      window: { from, to },
    });
  }

  try {
    const summary = await getAnalyticsSummary({
      from,
      to,
      preset: null,
      includeBackfill: false,
      env,
      now,
    });

    await sendAndLog(
      {
        from: fromEmail,
        to: toEmail,
        subject: `Ask Banjo Weekly Counts — ${from} to ${to}`,
        react: AnalyticsReportEmail({ summary }),
      },
      { event: "sendAnalyticsWeeklyReport" },
    );

    return NextResponse.json({
      status: "ok",
      environment: env,
      window: { from, to },
      totals: summary.primary.totals,
    });
  } catch (err) {
    await redis.del(dedupeKey).catch(() => undefined);
    console.error("[analytics-report] report generation or send failed", {
      event: "analytics_report_send_failed",
      env,
      err: err instanceof Error ? err.message : String(err),
    });
    return NextResponse.json(
      { error: "report_send_failed" },
      { status: 500 },
    );
  }
}
