import { Heading, Hr, Text } from "@react-email/components";
import { EmailLayout } from "@/lib/email/components/EmailLayout";
import { DataTable } from "@/lib/email/components/DataTable";
import { styles } from "@/lib/email/styles";
import type { AnalyticsSummaryResponse } from "@/lib/analytics/reporting";
import { ANALYTICS_READ_PLACEMENTS } from "@/lib/analytics/placement";

export interface AnalyticsReportEmailProps {
  summary: AnalyticsSummaryResponse;
}

const PLACEMENT_LABELS: Record<(typeof ANALYTICS_READ_PLACEMENTS)[number], string> = {
  criminal_defence: "Criminal Defence site",
  main_site_criminal: "Main site (Criminal Law page)",
  main_site_other: "Main site (other pages)",
  other: "Other external site",
  unknown: "Unknown",
  legacy_unsplit: "Pre-deploy (legacy unsplit)",
};

function formatUrgencyValue(
  total: number,
  counts: { urgent: number; non_urgent: number; unknown: number },
): string {
  const parts = [
    `urgent: ${counts.urgent}`,
    `non-urgent: ${counts.non_urgent}`,
    ...(counts.unknown > 0 ? [`unknown: ${counts.unknown}`] : []),
  ];
  return `${total} (${parts.join(", ")})`;
}

export default function AnalyticsReportEmail({
  summary,
}: AnalyticsReportEmailProps) {
  const { primary, companionIst, range } = summary;
  const label = `${range.from} to ${range.to}`;

  const placementRows = ANALYTICS_READ_PLACEMENTS.filter((placement) => {
    const counts = primary.byPlacement[placement];
    return (
      counts.chat_started > 0 ||
      counts.enquiry_referred > 0 ||
      counts.payment_completed > 0 ||
      counts.appointment_booked > 0
    );
  }).map((placement) => {
    const counts = primary.byPlacement[placement];
    return {
      label: PLACEMENT_LABELS[placement],
      value: `Chats: ${counts.chat_started} | Enquiries: ${counts.enquiry_referred} | Paid: ${counts.payment_completed} | Booked: ${counts.appointment_booked}`,
    };
  });

  return (
    <EmailLayout preview={`Ask Banjo weekly counts (${label})`}>
      <Heading style={styles.heading}>Ask Banjo Weekly Counts — {label}</Heading>

      <Text style={styles.paragraph}>
        Aggregate non-PII counts for environment <strong>{summary.environment}</strong>.
      </Text>

      <Heading as="h2" style={styles.subheading}>
        Primary window ({primary.timeZone})
      </Heading>
      <Text style={{ ...styles.paragraph, color: "#666", fontSize: "13px" }}>
        UTC bounds: [{primary.startUtcIso}, {primary.endUtcIso})
      </Text>
      <DataTable
        rows={[
          { label: "Chats started", value: String(primary.totals.chat_started) },
          {
            label: "Enquiries referred",
            value: formatUrgencyValue(
              primary.totals.enquiry_referred,
              primary.byUrgency.enquiry_referred,
            ),
          },
          {
            label: "Payments completed",
            value: formatUrgencyValue(
              primary.totals.payment_completed,
              primary.byUrgency.payment_completed,
            ),
          },
          {
            label: "Appointments booked",
            value: String(primary.totals.appointment_booked),
          },
        ]}
      />

      {placementRows.length > 0 && (
        <>
          <Heading as="h2" style={styles.subheading}>
            Placement split ({primary.timeZone})
          </Heading>
          <DataTable rows={placementRows} />
        </>
      )}

      <Hr style={styles.divider} />

      <Heading as="h2" style={styles.subheading}>
        Companion window ({companionIst.timeZone})
      </Heading>
      <Text style={{ ...styles.paragraph, color: "#666", fontSize: "13px" }}>
        UTC bounds: [{companionIst.startUtcIso}, {companionIst.endUtcIso})
      </Text>
      <DataTable
        rows={[
          {
            label: "Chats started",
            value: String(companionIst.totals.chat_started),
          },
          {
            label: "Enquiries referred",
            value: String(companionIst.totals.enquiry_referred),
          },
          {
            label: "Payments completed",
            value: String(companionIst.totals.payment_completed),
          },
          {
            label: "Appointments booked",
            value: String(companionIst.totals.appointment_booked),
          },
        ]}
      />

      <Hr style={styles.divider} />

      <Text style={{ ...styles.paragraph, color: "#666", fontSize: "13px" }}>
        This automated summary contains aggregate counts only. No chat text,
        contact details, session IDs, or URLs are stored or included.
      </Text>
    </EmailLayout>
  );
}
