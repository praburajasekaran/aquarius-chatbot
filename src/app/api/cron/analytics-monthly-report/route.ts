import { NextResponse } from "next/server";
import { redis } from "@/lib/kv";
import { sendAndLog } from "@/lib/resend";
import { validateEmail } from "@/lib/validators";
import { verifyBearerToken } from "@/lib/analytics/auth";
import { getAnalyticsEnvironment } from "@/lib/analytics/placement";
import {
  getAnalyticsSummary,
  getPreviousCompletedSydneyMonth,
} from "@/lib/analytics/reporting";
import AnalyticsMonthlyReportEmail, {
  formatMonthlyReportSubject,
} from "@/lib/email/templates/analytics-monthly-report";

export const runtime = "nodejs";
export const maxDuration = 30;

const MONTHLY_SEND_GUARD_TTL_SECONDS = 45 * 24 * 60 * 60;

// Strict recipient allowlist: monthly automated reports may only be delivered
// to the approved internal review inbox and never to client or firm lead inboxes.
const ALLOWED_MONTHLY_REPORT_RECIPIENTS = new Set<string>([
  "prabu@paretoid.com",
]);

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

  if (process.env.ANALYTICS_MONTHLY_REPORT_DELIVERY_ENABLED !== "true") {
    return NextResponse.json({
      status: "disabled",
      reason: "delivery_disabled",
      environment: env,
      month,
      window: { from, to },
    });
  }

  const fromEmail = process.env.RESEND_FROM_EMAIL?.trim();
  const toEmail = process.env.ANALYTICS_MONTHLY_REPORT_EMAIL?.trim();
  if (!fromEmail || !toEmail || !validateEmail(toEmail)) {
    console.error(
      "[analytics-monthly-report] RESEND_FROM_EMAIL or valid ANALYTICS_MONTHLY_REPORT_EMAIL missing",
      { event: "analytics_monthly_report_email_config_missing", env },
    );
    return NextResponse.json(
      { error: "email_configuration_missing" },
      { status: 500 },
    );
  }

  const normalizedTo = toEmail.toLowerCase();
  if (!ALLOWED_MONTHLY_REPORT_RECIPIENTS.has(normalizedTo)) {
    console.error(
      "[analytics-monthly-report] ANALYTICS_MONTHLY_REPORT_EMAIL is not on the approved allowlist",
      { event: "analytics_monthly_report_recipient_not_allowed", env },
    );
    return NextResponse.json(
      { error: "recipient_not_allowed" },
      { status: 500 },
    );
  }

  const dedupeKey = `analytics:v1:${env}:monthly-report-sent:${month}`;
  let claimed: string | null;
  try {
    claimed = await redis.set(dedupeKey, now.toISOString(), {
      nx: true,
      ex: MONTHLY_SEND_GUARD_TTL_SECONDS,
    });
  } catch (err) {
    console.error(
      "[analytics-monthly-report] dedupe lock failed — failing closed",
      {
        event: "analytics_monthly_report_dedupe_failed",
        env,
        month,
        err: err instanceof Error ? err.message : String(err),
      },
    );
    return NextResponse.json(
      { error: "storage_unavailable" },
      { status: 503 },
    );
  }

  if (claimed !== "OK") {
    return NextResponse.json({
      status: "skipped",
      reason: "already_sent_for_month",
      environment: env,
      month,
      window: { from, to },
    });
  }

  try {
    const summary = await getAnalyticsSummary({
      from,
      to,
      preset: "last_month",
      includeBackfill: true,
      env,
      now,
    });

    await sendAndLog(
      {
        from: fromEmail,
        to: normalizedTo,
        subject: formatMonthlyReportSubject(month),
        react: AnalyticsMonthlyReportEmail({
          summary,
          month,
          istCompanionPlacement: "bottom-reconciliation",
        }),
      },
      { event: "sendAnalyticsMonthlyReport" },
    );

    return NextResponse.json({
      status: "ok",
      environment: env,
      month,
      window: { from, to },
      totals: summary.primary.totals,
    });
  } catch (err) {
    await redis.del(dedupeKey).catch(() => undefined);
    console.error(
      "[analytics-monthly-report] report generation or send failed",
      {
        event: "analytics_monthly_report_send_failed",
        env,
        month,
        err: err instanceof Error ? err.message : String(err),
      },
    );
    return NextResponse.json(
      { error: "report_send_failed" },
      { status: 500 },
    );
  }
}
