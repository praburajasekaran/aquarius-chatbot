import type { CSSProperties } from "react";
import { Heading, Hr, Section, Text } from "@react-email/components";
import { EmailLayout } from "@/lib/email/components/EmailLayout";
import { styles, tokens } from "@/lib/email/styles";
import {
  ANALYTICS_READ_PLACEMENTS,
  type AnalyticsReadPlacement,
} from "@/lib/analytics/placement";
import type {
  AnalyticsSummaryResponse,
  ManualBackfillSnapshot,
  TimezoneReportBlock,
  UrgencyCounts,
} from "@/lib/analytics/reporting";
import {
  ANALYTICS_DEPLOY_CUTOVERS,
  computeConversionRate,
  doesBackfillOverlapRange,
  formatConversionPercent,
  formatCutoverDate,
  getWindowCoverage,
  type CoverageStatus,
  type WindowCoverage,
} from "@/lib/analytics/coverage";

export interface AnalyticsMonthlyReportEmailProps {
  summary: AnalyticsSummaryResponse;
  month: string;
}

const PLACEMENT_LABELS: Record<AnalyticsReadPlacement, string> = {
  criminal_defence: "Criminal Defence site",
  main_site_criminal: "Main site — Criminal Law page",
  main_site_other: "Main site — other pages",
  other: "Other external site",
  unknown: "Unattributed / other",
  legacy_unsplit: "Recorded before site breakdown went live",
};

const localStyles = {
  kicker: {
    color: tokens.colors.brandAccessible,
    fontSize: "12px",
    fontWeight: 700,
    letterSpacing: "0.04em",
    textTransform: "uppercase",
    margin: "0 0 6px",
  } satisfies CSSProperties,
  subtitle: {
    color: tokens.colors.textMuted,
    fontSize: "13px",
    lineHeight: "20px",
    margin: "0 0 16px",
  } satisfies CSSProperties,
  summaryBox: {
    backgroundColor: tokens.colors.background,
    borderLeft: `4px solid ${tokens.colors.brand}`,
    borderRadius: "4px",
    padding: "14px 16px",
    margin: "0 0 20px",
  } satisfies CSSProperties,
  summaryText: {
    color: tokens.colors.text,
    fontSize: "15px",
    lineHeight: "23px",
    margin: 0,
  } satisfies CSSProperties,
  table: {
    borderCollapse: "collapse",
    width: "100%",
    margin: "12px 0 16px",
    fontSize: "13px",
  } satisfies CSSProperties,
  th: {
    backgroundColor: tokens.colors.background,
    color: tokens.colors.text,
    border: `1px solid ${tokens.colors.border}`,
    padding: "8px 10px",
    textAlign: "left",
    fontWeight: 600,
  } satisfies CSSProperties,
  thNum: {
    backgroundColor: tokens.colors.background,
    color: tokens.colors.text,
    border: `1px solid ${tokens.colors.border}`,
    padding: "8px 10px",
    textAlign: "right",
    fontWeight: 600,
  } satisfies CSSProperties,
  td: {
    border: `1px solid ${tokens.colors.border}`,
    padding: "8px 10px",
    color: tokens.colors.text,
    verticalAlign: "top",
  } satisfies CSSProperties,
  tdNum: {
    border: `1px solid ${tokens.colors.border}`,
    padding: "8px 10px",
    color: tokens.colors.text,
    textAlign: "right",
    verticalAlign: "top",
    fontVariantNumeric: "tabular-nums",
  } satisfies CSSProperties,
  metricValue: {
    color: tokens.colors.brandAccessible,
    fontWeight: 700,
    fontSize: "15px",
  } satisfies CSSProperties,
  metricDetail: {
    color: tokens.colors.textMuted,
    fontSize: "12px",
    lineHeight: "18px",
    display: "block",
    marginTop: "2px",
  } satisfies CSSProperties,
  footnote: {
    color: tokens.colors.textMuted,
    fontSize: "12px",
    lineHeight: "18px",
    margin: "0 0 16px",
  } satisfies CSSProperties,
  backfillBox: {
    backgroundColor: tokens.colors.background,
    border: `1px solid ${tokens.colors.border}`,
    borderRadius: "6px",
    padding: "12px 14px",
    margin: "16px 0",
  } satisfies CSSProperties,
  backfillTitle: {
    color: tokens.colors.text,
    fontSize: "13px",
    fontWeight: 600,
    margin: "0 0 6px",
  } satisfies CSSProperties,
  reconciliationBox: {
    backgroundColor: tokens.colors.background,
    border: `1px dashed ${tokens.colors.border}`,
    borderRadius: "6px",
    padding: "14px 16px",
    margin: "0 0 16px",
  } satisfies CSSProperties,
  reconciliationHeading: {
    color: tokens.colors.textMuted,
    fontSize: "13px",
    fontWeight: 700,
    textTransform: "uppercase",
    letterSpacing: "0.03em",
    margin: "0 0 6px",
  } satisfies CSSProperties,
  reconciliationMeta: {
    color: tokens.colors.textFaint,
    fontFamily: tokens.fonts.mono,
    fontSize: "11px",
    lineHeight: "16px",
    margin: "0 0 8px",
  } satisfies CSSProperties,
} as const;

export function formatMonthLabel(month: string): string {
  const match = /^(\d{4})-(\d{2})$/.exec(month);
  if (!match) return month;
  const year = Number(match[1]);
  const monthIndex = Number(match[2]) - 1;
  if (monthIndex < 0 || monthIndex > 11) return month;
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "UTC",
    month: "long",
    year: "numeric",
  }).format(new Date(Date.UTC(year, monthIndex, 1)));
}

export function formatMonthlyReportSubject(month: string): string {
  return `Ask Banjo Monthly Performance Report — ${formatMonthLabel(month)}`;
}

function formatIsoDateShort(dateStr: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr);
  if (!match) return dateStr;
  const d = new Date(
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])),
  );
  return new Intl.DateTimeFormat("en-AU", {
    timeZone: "UTC",
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
}

function formatDateRangeLabel(from: string, to: string): string {
  const fromMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(from);
  const toMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(to);
  if (fromMatch && toMatch && fromMatch[1] === toMatch[1]) {
    const startDay = new Intl.DateTimeFormat("en-AU", {
      timeZone: "UTC",
      day: "numeric",
      month: "short",
    }).format(
      new Date(
        Date.UTC(
          Number(fromMatch[1]),
          Number(fromMatch[2]) - 1,
          Number(fromMatch[3]),
        ),
      ),
    );
    return `${startDay} – ${formatIsoDateShort(to)}`;
  }
  return `${formatIsoDateShort(from)} – ${formatIsoDateShort(to)}`;
}

function formatUrgencySplit(counts: UrgencyCounts): string {
  const parts = [
    `${counts.urgent} urgent`,
    `${counts.non_urgent} standard`,
    ...(counts.unknown > 0 ? [`${counts.unknown} unknown`] : []),
  ];
  return parts.join(", ");
}

function formatMetricCell(count: number, status: CoverageStatus): string {
  if (status === "untracked") return "Not tracked";
  if (status === "partial") return `${count}*`;
  return String(count);
}

function formatRateLabel(
  rate: string | null,
  denominatorLabel: string,
  numeratorCoverage: CoverageStatus,
  denominatorCoverage: CoverageStatus,
): string {
  if (rate) return `${rate} of ${denominatorLabel}`;
  if (numeratorCoverage === "full" && denominatorCoverage === "full") {
    return "—";
  }
  return "— (rate requires full-month coverage)";
}

function buildExecutiveSummary(
  monthLabel: string,
  primary: TimezoneReportBlock,
  coverage: WindowCoverage,
): string {
  const allFull =
    coverage.chat_started === "full" &&
    coverage.enquiry_referred === "full" &&
    coverage.payment_completed === "full" &&
    coverage.appointment_booked === "full";

  const allUntracked =
    coverage.chat_started === "untracked" &&
    coverage.enquiry_referred === "untracked" &&
    coverage.payment_completed === "untracked" &&
    coverage.appointment_booked === "untracked";

  if (allUntracked) {
    return `Automated Ask Banjo analytics tracking was not yet live during ${monthLabel}. Metrics for this period are marked as Not tracked rather than zero.`;
  }

  if (allFull) {
    const { chat_started, enquiry_referred, payment_completed, appointment_booked } =
      primary.totals;
    let lead = `In ${monthLabel}, Ask Banjo started ${chat_started} visitor conversations across Aquarius Lawyers websites, resulting in ${enquiry_referred} referred enquiries, ${payment_completed} paid consultations, and ${appointment_booked} booked appointments.`;
    if (coverage.placement_split === "full" && chat_started > 0) {
      const topPlacement = ANALYTICS_READ_PLACEMENTS.filter(
        (p) => p !== "legacy_unsplit",
      )
        .map((placement) => ({
          placement,
          chats: primary.byPlacement[placement].chat_started,
        }))
        .sort((a, b) => b.chats - a.chats)[0];

      if (topPlacement && topPlacement.chats > 0) {
        const share = Math.round((topPlacement.chats / chat_started) * 100);
        lead += ` ${share}% of conversations started on ${PLACEMENT_LABELS[topPlacement.placement]}.`;
      }
    }
    return lead;
  }

  const fullFunnelDate = formatCutoverDate(
    ANALYTICS_DEPLOY_CUTOVERS.enquiry_referred.liveAtUtc,
    primary.timeZone,
  );
  const chatSummary =
    coverage.chat_started === "full"
      ? `${primary.totals.chat_started} visitor conversations across the full month`
      : coverage.chat_started === "partial"
        ? `${primary.totals.chat_started} visitor conversations recorded after chat tracking went live on ${formatCutoverDate(ANALYTICS_DEPLOY_CUTOVERS.chat_started.liveAtUtc, primary.timeZone)}`
        : "no automated conversation counts (pre-tracking period)";

  if (coverage.enquiry_referred === "partial") {
    return `In ${monthLabel}, Ask Banjo recorded ${chatSummary}. Full-funnel tracking (enquiries, paid consultations, appointments, and site breakdown) went live on ${fullFunnelDate}; earlier activity in ${monthLabel} is not tracked and is not zero.`;
  }

  return `In ${monthLabel}, Ask Banjo recorded ${chatSummary}. Enquiry, payment, appointment, and site-breakdown tracking went live on ${fullFunnelDate}, so those metrics are marked Not tracked for this month rather than zero.`;
}

function renderBackfillSection(backfill: ManualBackfillSnapshot) {
  const metricEntries: Array<[string, number | null | undefined]> = [
    ["Conversations started", backfill.counts.chat_started],
    ["Enquiries referred", backfill.counts.enquiry_referred],
    ["Consultations paid", backfill.counts.payment_completed],
    ["Appointments booked", backfill.counts.appointment_booked],
  ];

  const available = metricEntries
    .filter(([, value]) => typeof value === "number")
    .map(([label, value]) => `${label}: ${value}`);

  return (
    <Section style={localStyles.backfillBox}>
      <Text style={localStyles.backfillTitle}>
        Historical backfill (external export — separate from live totals)
      </Text>
      <Text style={localStyles.footnote}>
        An external manual backfill snapshot overlaps this reporting period (
        {backfill.window.from} to {backfill.window.to}, {backfill.window.timeZone}
        ). These figures are shown separately and are never added to live
        automated counts above.
      </Text>
      {available.length > 0 && (
        <Text style={{ ...styles.paragraphMuted, margin: "4px 0 0" }}>
          {available.join(" · ")}
        </Text>
      )}
      {backfill.provenance && (
        <Text style={{ ...styles.footer, marginTop: "6px" }}>
          Source note: {backfill.provenance}
        </Text>
      )}
    </Section>
  );
}

function renderIstCompanionBlock(
  dateRangeLabel: string,
  companionIst: TimezoneReportBlock,
  istCoverage: WindowCoverage,
) {
  const chats = formatMetricCell(
    companionIst.totals.chat_started,
    istCoverage.chat_started,
  );
  const enquiries = formatMetricCell(
    companionIst.totals.enquiry_referred,
    istCoverage.enquiry_referred,
  );
  const paid = formatMetricCell(
    companionIst.totals.payment_completed,
    istCoverage.payment_completed,
  );
  const booked = formatMetricCell(
    companionIst.totals.appointment_booked,
    istCoverage.appointment_booked,
  );

  return (
    <Section style={localStyles.reconciliationBox}>
      <Text style={localStyles.reconciliationHeading}>
        Internal reconciliation — Asia/Kolkata (IST)
      </Text>
      <Text style={localStyles.reconciliationMeta}>
        Window: {dateRangeLabel} ({companionIst.timeZone}) · UTC [
        {companionIst.startUtcIso}, {companionIst.endUtcIso})
      </Text>
      <Text style={{ ...styles.paragraphMuted, margin: 0 }}>
        Chats: <strong>{chats}</strong> · Enquiries:{" "}
        <strong>{enquiries}</strong> · Paid: <strong>{paid}</strong> · Booked:{" "}
        <strong>{booked}</strong>
      </Text>
    </Section>
  );
}

export default function AnalyticsMonthlyReportEmail({
  summary,
  month,
}: AnalyticsMonthlyReportEmailProps) {
  const { primary, companionIst, range, backfill } = summary;
  const monthLabel = formatMonthLabel(month);
  const dateRangeLabel = formatDateRangeLabel(range.from, range.to);
  const coverage = getWindowCoverage(primary.startUtcIso, primary.endUtcIso);
  const istCoverage = getWindowCoverage(
    companionIst.startUtcIso,
    companionIst.endUtcIso,
  );

  const chatCutoverLabel = formatCutoverDate(
    ANALYTICS_DEPLOY_CUTOVERS.chat_started.liveAtUtc,
    primary.timeZone,
  );
  const fullFunnelCutoverLabel = formatCutoverDate(
    ANALYTICS_DEPLOY_CUTOVERS.enquiry_referred.liveAtUtc,
    primary.timeZone,
  );

  const enquiryRate = formatConversionPercent(
    computeConversionRate({
      numerator: primary.totals.enquiry_referred,
      denominator: primary.totals.chat_started,
      numeratorCoverage: coverage.enquiry_referred,
      denominatorCoverage: coverage.chat_started,
    }),
  );
  const paidRate = formatConversionPercent(
    computeConversionRate({
      numerator: primary.totals.payment_completed,
      denominator: primary.totals.enquiry_referred,
      numeratorCoverage: coverage.payment_completed,
      denominatorCoverage: coverage.enquiry_referred,
    }),
  );
  const bookedRate = formatConversionPercent(
    computeConversionRate({
      numerator: primary.totals.appointment_booked,
      denominator: primary.totals.payment_completed,
      numeratorCoverage: coverage.appointment_booked,
      denominatorCoverage: coverage.payment_completed,
    }),
  );

  const hasPartialChat = coverage.chat_started === "partial";
  const hasPartialDownstream =
    coverage.placement_split === "partial" ||
    coverage.enquiry_referred === "partial" ||
    coverage.payment_completed === "partial" ||
    coverage.appointment_booked === "partial";
  const hasPartialMetric = hasPartialChat || hasPartialDownstream;

  const partialFootnote =
    hasPartialDownstream && hasPartialChat
      ? `* Partial month: full-funnel tracking began ${fullFunnelCutoverLabel} and conversations started tracking began ${chatCutoverLabel}. Earlier activity in ${monthLabel} is not tracked and is not zero. Conversion rates show — until full-month coverage is available.`
      : hasPartialDownstream
        ? `* Partial month: tracked from ${fullFunnelCutoverLabel}. Earlier activity in ${monthLabel} is not tracked and is not zero. Conversion rates show — until full-month coverage is available.`
        : hasPartialChat
          ? `* Partial month: conversations started tracked from ${chatCutoverLabel}. Earlier activity in ${monthLabel} is not tracked and is not zero. Conversion rates show — until full-month coverage is available.`
          : null;

  const hasUntrackedMetric =
    coverage.chat_started === "untracked" ||
    coverage.enquiry_referred === "untracked" ||
    coverage.payment_completed === "untracked" ||
    coverage.appointment_booked === "untracked";

  const legacyChats = primary.byPlacement.legacy_unsplit.chat_started;

  const placementRows = ANALYTICS_READ_PLACEMENTS.filter((placement) => {
    const counts = primary.byPlacement[placement];
    return (
      counts.chat_started > 0 ||
      counts.enquiry_referred > 0 ||
      counts.payment_completed > 0 ||
      counts.appointment_booked > 0
    );
  });

  const showBackfill = doesBackfillOverlapRange(backfill, range);
  const executiveSummary = buildExecutiveSummary(monthLabel, primary, coverage);
  const istBlock = renderIstCompanionBlock(
    dateRangeLabel,
    companionIst,
    istCoverage,
  );

  return (
    <EmailLayout
      preview={`Ask Banjo Monthly Report — ${monthLabel}`}
      showFooter={false}
    >
      <Text style={localStyles.kicker}>Aquarius Lawyers · Ask Banjo</Text>
      <Heading style={styles.heading}>
        Ask Banjo Monthly Report — {monthLabel}
      </Heading>
      <Text style={localStyles.subtitle}>
        Reporting period: {dateRangeLabel} ({primary.timeZone})
      </Text>

      <Section style={localStyles.summaryBox}>
        <Text style={localStyles.summaryText}>{executiveSummary}</Text>
      </Section>

      <Heading as="h2" style={styles.subheading}>
        Funnel Performance ({primary.timeZone})
      </Heading>

      <table style={localStyles.table}>
        <thead>
          <tr>
            <th style={localStyles.th}>Metric</th>
            <th style={localStyles.thNum}>Count</th>
            <th style={localStyles.th}>Conversion &amp; breakdown</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td style={localStyles.td}>Conversations started</td>
            <td style={localStyles.tdNum}>
              <span style={localStyles.metricValue}>
                {formatMetricCell(
                  primary.totals.chat_started,
                  coverage.chat_started,
                )}
              </span>
            </td>
            <td style={localStyles.td}>
              {coverage.chat_started === "untracked"
                ? `Not tracked (live from ${chatCutoverLabel})`
                : coverage.chat_started === "partial"
                  ? `Partial month (tracked from ${chatCutoverLabel})`
                  : legacyChats > 0
                    ? `All placements (includes ${legacyChats} recorded before site breakdown went live on ${fullFunnelCutoverLabel})`
                    : "All placements"}
            </td>
          </tr>

          <tr>
            <td style={localStyles.td}>Enquiries referred</td>
            <td style={localStyles.tdNum}>
              <span style={localStyles.metricValue}>
                {formatMetricCell(
                  primary.totals.enquiry_referred,
                  coverage.enquiry_referred,
                )}
              </span>
            </td>
            <td style={localStyles.td}>
              {coverage.enquiry_referred === "untracked" ? (
                `Not tracked (live from ${fullFunnelCutoverLabel})`
              ) : (
                <>
                  <span>
                    {formatRateLabel(
                      enquiryRate,
                      "chats",
                      coverage.enquiry_referred,
                      coverage.chat_started,
                    )}
                  </span>
                  <span style={localStyles.metricDetail}>
                    {formatUrgencySplit(primary.byUrgency.enquiry_referred)}
                    {coverage.enquiry_referred === "partial"
                      ? ` · Partial month (tracked from ${fullFunnelCutoverLabel})`
                      : ""}
                  </span>
                </>
              )}
            </td>
          </tr>

          <tr>
            <td style={localStyles.td}>Consultations paid</td>
            <td style={localStyles.tdNum}>
              <span style={localStyles.metricValue}>
                {formatMetricCell(
                  primary.totals.payment_completed,
                  coverage.payment_completed,
                )}
              </span>
            </td>
            <td style={localStyles.td}>
              {coverage.payment_completed === "untracked" ? (
                `Not tracked (live from ${fullFunnelCutoverLabel})`
              ) : (
                <>
                  <span>
                    {formatRateLabel(
                      paidRate,
                      "enquiries",
                      coverage.payment_completed,
                      coverage.enquiry_referred,
                    )}
                  </span>
                  <span style={localStyles.metricDetail}>
                    {formatUrgencySplit(primary.byUrgency.payment_completed)}
                    {coverage.payment_completed === "partial"
                      ? ` · Partial month (tracked from ${fullFunnelCutoverLabel})`
                      : ""}
                  </span>
                </>
              )}
            </td>
          </tr>

          <tr>
            <td style={localStyles.td}>Appointments booked</td>
            <td style={localStyles.tdNum}>
              <span style={localStyles.metricValue}>
                {formatMetricCell(
                  primary.totals.appointment_booked,
                  coverage.appointment_booked,
                )}
              </span>
            </td>
            <td style={localStyles.td}>
              {coverage.appointment_booked === "untracked" ? (
                `Not tracked (live from ${fullFunnelCutoverLabel})`
              ) : (
                <>
                  <span>
                    {formatRateLabel(
                      bookedRate,
                      "paid consultations",
                      coverage.appointment_booked,
                      coverage.payment_completed,
                    )}
                  </span>
                  <span style={localStyles.metricDetail}>
                    Online bookings (urgent matters route to direct firm
                    contact)
                    {coverage.appointment_booked === "partial"
                      ? ` · Partial month (tracked from ${fullFunnelCutoverLabel})`
                      : ""}
                  </span>
                </>
              )}
            </td>
          </tr>
        </tbody>
      </table>

      {hasPartialMetric && partialFootnote && (
        <Text style={localStyles.footnote}>{partialFootnote}</Text>
      )}

      {hasUntrackedMetric && (
        <Text style={localStyles.footnote}>
          Metrics marked &ldquo;Not tracked&rdquo; were not yet instrumented
          during {monthLabel} and represent pre-tracking gaps rather than zero
          activity.
        </Text>
      )}

      {placementRows.length > 0 && (
        <>
          <Heading as="h2" style={styles.subheading}>
            Performance by Website Placement ({primary.timeZone})
          </Heading>
          <table style={localStyles.table}>
            <thead>
              <tr>
                <th style={localStyles.th}>Website placement</th>
                <th style={localStyles.thNum}>Chats</th>
                <th style={localStyles.thNum}>Enquiries</th>
                <th style={localStyles.thNum}>Paid</th>
                <th style={localStyles.thNum}>Booked</th>
              </tr>
            </thead>
            <tbody>
              {placementRows.map((placement) => {
                const counts = primary.byPlacement[placement];
                const isLegacy = placement === "legacy_unsplit";
                return (
                  <tr key={placement}>
                    <td style={localStyles.td}>
                      {PLACEMENT_LABELS[placement]}
                    </td>
                    <td style={localStyles.tdNum}>
                      {formatMetricCell(
                        counts.chat_started,
                        isLegacy
                          ? coverage.chat_started
                          : coverage.placement_split,
                      )}
                    </td>
                    <td style={localStyles.tdNum}>
                      {isLegacy && counts.enquiry_referred === 0
                        ? "—"
                        : formatMetricCell(
                            counts.enquiry_referred,
                            coverage.enquiry_referred,
                          )}
                    </td>
                    <td style={localStyles.tdNum}>
                      {isLegacy && counts.payment_completed === 0
                        ? "—"
                        : formatMetricCell(
                            counts.payment_completed,
                            coverage.payment_completed,
                          )}
                    </td>
                    <td style={localStyles.tdNum}>
                      {isLegacy && counts.appointment_booked === 0
                        ? "—"
                        : formatMetricCell(
                            counts.appointment_booked,
                            coverage.appointment_booked,
                          )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </>
      )}

      {showBackfill && backfill && renderBackfillSection(backfill)}

      <Hr style={styles.divider} />

      {istBlock}

      <Text style={styles.footer}>
        Prepared automatically for internal review from Ask Banjo aggregate
        analytics. Contains aggregate counts only — no personal details, chat
        transcripts, URLs, or visitor identifiers.
      </Text>
    </EmailLayout>
  );
}
