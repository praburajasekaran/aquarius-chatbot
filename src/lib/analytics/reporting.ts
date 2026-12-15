import { z } from "zod";
import { redis } from "@/lib/kv";
import {
  ANALYTICS_METRICS,
  analyticsMetaKey,
  analyticsSetKey,
  type AnalyticsMetric,
} from "@/lib/analytics/events";
import {
  ANALYTICS_READ_PLACEMENTS,
  ANALYTICS_READ_URGENCIES,
  getAnalyticsEnvironment,
  isAnalyticsPlacement,
  normalizeUrgency,
  type AnalyticsReadPlacement,
  type AnalyticsReadUrgency,
} from "@/lib/analytics/placement";

export const PRIMARY_TIMEZONE = "Australia/Sydney";
export const COMPANION_TIMEZONE = "Asia/Kolkata";
export const MAX_RANGE_DAYS = 366;

export const ANALYTICS_PRESETS = [
  "today",
  "yesterday",
  "last_7_days",
  "last_30_days",
  "this_month",
  "last_month",
] as const;

export type AnalyticsPreset = (typeof ANALYTICS_PRESETS)[number];

export const ManualBackfillSnapshotSchema = z
  .object({
    source: z.literal("manual_backfill"),
    window: z
      .object({
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        timeZone: z.string().min(1).max(64),
        startUtcIso: z.string().min(1).max(64).optional(),
        endUtcIso: z.string().min(1).max(64).optional(),
      })
      .strict(),
    counts: z
      .object({
        chat_started: z.number().int().nonnegative().nullable().optional(),
        enquiry_referred: z.number().int().nonnegative().nullable().optional(),
        payment_completed: z.number().int().nonnegative().nullable().optional(),
        appointment_booked: z.number().int().nonnegative().nullable().optional(),
      })
      .strict(),
    provenance: z.string().max(240).optional(),
    recordedAtUtc: z.string().max(64).optional(),
  })
  .strict();

export type ManualBackfillSnapshot = z.infer<
  typeof ManualBackfillSnapshotSchema
>;

export type MetricTotals = Record<AnalyticsMetric, number>;
export type PlacementBreakdown = Record<AnalyticsReadPlacement, MetricTotals>;
export type UrgencyCounts = Record<AnalyticsReadUrgency, number>;

export interface DailyAnalyticsRow {
  date: string;
  startUtcIso: string;
  endUtcIso: string;
  totals: MetricTotals;
  byPlacement: PlacementBreakdown;
}

export interface TimezoneReportBlock {
  timeZone: string;
  startUtcIso: string;
  endUtcIso: string;
  totals: MetricTotals;
  byPlacement: PlacementBreakdown;
  byUrgency: {
    enquiry_referred: UrgencyCounts;
    payment_completed: UrgencyCounts;
  };
  daily: DailyAnalyticsRow[];
}

export interface AnalyticsSummaryResponse {
  schemaVersion: 1;
  environment: string;
  generatedAtUtc: string;
  range: {
    from: string;
    to: string;
    preset: AnalyticsPreset | null;
  };
  primary: TimezoneReportBlock;
  companionIst: TimezoneReportBlock;
  backfill: ManualBackfillSnapshot | null;
}

interface EventPoint {
  metric: AnalyticsMetric;
  timestampMs: number;
  placement: AnalyticsReadPlacement;
  urgency: AnalyticsReadUrgency;
}

const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;
const HMGET_CHUNK_SIZE = 500;

function createEmptyTotals(): MetricTotals {
  return {
    chat_started: 0,
    enquiry_referred: 0,
    payment_completed: 0,
    appointment_booked: 0,
  };
}

function createEmptyPlacementBreakdown(): PlacementBreakdown {
  const breakdown = {} as PlacementBreakdown;
  for (const placement of ANALYTICS_READ_PLACEMENTS) {
    breakdown[placement] = createEmptyTotals();
  }
  return breakdown;
}

function createEmptyUrgencyCounts(): UrgencyCounts {
  const counts = {} as UrgencyCounts;
  for (const urgency of ANALYTICS_READ_URGENCIES) {
    counts[urgency] = 0;
  }
  return counts;
}

export function parseIsoDate(
  dateStr: string,
): { year: number; month: number; day: number } | null {
  const match = DATE_PATTERN.exec(dateStr);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

function formatDateParts(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function addDaysToIsoDate(dateStr: string, deltaDays: number): string {
  const parsed = parseIsoDate(dateStr);
  if (!parsed) {
    throw new Error(`Invalid ISO date: ${dateStr}`);
  }
  const d = new Date(Date.UTC(parsed.year, parsed.month - 1, parsed.day + deltaDays));
  return formatDateParts(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}

export function enumerateDates(from: string, to: string): string[] {
  const dates: string[] = [];
  let cursor = from;
  while (cursor <= to) {
    dates.push(cursor);
    cursor = addDaysToIsoDate(cursor, 1);
  }
  return dates;
}

function getZoneParts(utcMs: number, timeZone: string) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).formatToParts(new Date(utcMs));

  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? "0");
  return {
    year: get("year"),
    month: get("month"),
    day: get("day"),
    hour: get("hour") === 24 ? 0 : get("hour"),
    minute: get("minute"),
    second: get("second"),
  };
}

export function getLocalDateString(utcMs: number, timeZone: string): string {
  const parts = getZoneParts(utcMs, timeZone);
  return formatDateParts(parts.year, parts.month, parts.day);
}

// Resolves local YYYY-MM-DD 00:00:00.000 in `timeZone` to exact UTC epoch ms.
// Two refinement passes converge across Australia/Sydney DST offset changes.
export function localMidnightToUtcMs(dateStr: string, timeZone: string): number {
  const parsed = parseIsoDate(dateStr);
  if (!parsed) {
    throw new Error(`Invalid ISO date: ${dateStr}`);
  }
  const targetAsUtc = Date.UTC(parsed.year, parsed.month - 1, parsed.day, 0, 0, 0, 0);

  const offsetAt = (ms: number) => {
    const p = getZoneParts(ms, timeZone);
    const localAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second, 0);
    return localAsUtc - ms;
  };

  const firstPass = targetAsUtc - offsetAt(targetAsUtc);
  const secondPass = targetAsUtc - offsetAt(firstPass);
  return secondPass;
}

export function getLocalDateBoundsUtc(
  fromDate: string,
  toDate: string,
  timeZone: string,
): {
  startUtcMs: number;
  endUtcMs: number;
  startUtcIso: string;
  endUtcIso: string;
} {
  const startUtcMs = localMidnightToUtcMs(fromDate, timeZone);
  const endUtcMs = localMidnightToUtcMs(addDaysToIsoDate(toDate, 1), timeZone);
  return {
    startUtcMs,
    endUtcMs,
    startUtcIso: new Date(startUtcMs).toISOString(),
    endUtcIso: new Date(endUtcMs).toISOString(),
  };
}

export function resolveDateRange(params: {
  from?: string | null;
  to?: string | null;
  preset?: string | null;
  now?: Date;
}):
  | { ok: true; from: string; to: string; preset: AnalyticsPreset | null }
  | { ok: false; error: string } {
  const nowMs = (params.now ?? new Date()).getTime();
  const todaySydney = getLocalDateString(nowMs, PRIMARY_TIMEZONE);

  if (params.from || params.to) {
    if (!params.from || !params.to) {
      return {
        ok: false,
        error: "Both 'from' and 'to' query parameters are required together (YYYY-MM-DD).",
      };
    }
    const fromParsed = parseIsoDate(params.from);
    const toParsed = parseIsoDate(params.to);
    if (!fromParsed || !toParsed) {
      return {
        ok: false,
        error: "Invalid date format. Use YYYY-MM-DD for 'from' and 'to'.",
      };
    }
    if (params.from > params.to) {
      return {
        ok: false,
        error: "'from' date must be on or before 'to' date.",
      };
    }
    const msPerDay = 24 * 60 * 60 * 1000;
    const dayCount =
      Math.round(
        (Date.UTC(toParsed.year, toParsed.month - 1, toParsed.day) -
          Date.UTC(fromParsed.year, fromParsed.month - 1, fromParsed.day)) /
          msPerDay,
      ) + 1;
    if (dayCount > MAX_RANGE_DAYS) {
      return {
        ok: false,
        error: `Date range exceeds maximum of ${MAX_RANGE_DAYS} days.`,
      };
    }
    return { ok: true, from: params.from, to: params.to, preset: null };
  }

  const presetRaw = params.preset ?? "last_30_days";
  if (!(ANALYTICS_PRESETS as readonly string[]).includes(presetRaw)) {
    return {
      ok: false,
      error: `Unknown preset '${presetRaw}'. Valid presets: ${ANALYTICS_PRESETS.join(", ")}.`,
    };
  }
  const preset = presetRaw as AnalyticsPreset;
  const parsedToday = parseIsoDate(todaySydney)!;

  switch (preset) {
    case "today":
      return { ok: true, from: todaySydney, to: todaySydney, preset };
    case "yesterday": {
      const y = addDaysToIsoDate(todaySydney, -1);
      return { ok: true, from: y, to: y, preset };
    }
    case "last_7_days":
      return {
        ok: true,
        from: addDaysToIsoDate(todaySydney, -6),
        to: todaySydney,
        preset,
      };
    case "last_30_days":
      return {
        ok: true,
        from: addDaysToIsoDate(todaySydney, -29),
        to: todaySydney,
        preset,
      };
    case "this_month": {
      const firstOfMonth = formatDateParts(parsedToday.year, parsedToday.month, 1);
      return { ok: true, from: firstOfMonth, to: todaySydney, preset };
    }
    case "last_month": {
      const prevYear = parsedToday.month === 1 ? parsedToday.year - 1 : parsedToday.year;
      const prevMonth = parsedToday.month === 1 ? 12 : parsedToday.month - 1;
      const firstOfPrev = formatDateParts(prevYear, prevMonth, 1);
      const firstOfCurrent = formatDateParts(parsedToday.year, parsedToday.month, 1);
      const lastOfPrev = addDaysToIsoDate(firstOfCurrent, -1);
      return { ok: true, from: firstOfPrev, to: lastOfPrev, preset };
    }
  }
}

export function getPreviousCompletedSydneyMonth(now: Date = new Date()): {
  month: string;
  from: string;
  to: string;
} {
  const resolved = resolveDateRange({ preset: "last_month", now });
  if (!resolved.ok) {
    throw new Error(resolved.error);
  }
  return {
    month: resolved.from.slice(0, 7),
    from: resolved.from,
    to: resolved.to,
  };
}

export function manualBackfillKey(
  env: string = getAnalyticsEnvironment(),
): string {
  return `analytics:v1:${env}:manual-backfill`;
}

export async function readManualBackfillSnapshot(
  env: string = getAnalyticsEnvironment(),
): Promise<ManualBackfillSnapshot | null> {
  try {
    const raw = await redis.get<unknown>(manualBackfillKey(env));
    if (!raw) return null;
    const candidate = typeof raw === "string" ? JSON.parse(raw) : raw;
    const parsed = ManualBackfillSnapshotSchema.safeParse(candidate);
    if (!parsed.success) {
      console.warn("[analytics] manual backfill snapshot failed schema check", {
        event: "analytics_backfill_invalid",
        env,
      });
      return null;
    }
    return parsed.data;
  } catch (error) {
    console.warn("[analytics] manual backfill read failed", {
      event: "analytics_backfill_read_failed",
      env,
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

function parseRawMeta(
  metric: AnalyticsMetric,
  raw: unknown,
): { placement: AnalyticsReadPlacement; urgency: AnalyticsReadUrgency } {
  if (raw == null) {
    return {
      placement: metric === "chat_started" ? "legacy_unsplit" : "unknown",
      urgency: "unknown",
    };
  }
  try {
    const obj = (typeof raw === "string" ? JSON.parse(raw) : raw) as {
      p?: unknown;
      u?: unknown;
    };
    const placement: AnalyticsReadPlacement = isAnalyticsPlacement(obj?.p)
      ? obj.p
      : metric === "chat_started"
        ? "legacy_unsplit"
        : "unknown";
    const urgency = normalizeUrgency(
      typeof obj?.u === "string" ? obj.u : undefined,
    );
    return { placement, urgency };
  } catch {
    return {
      placement: metric === "chat_started" ? "legacy_unsplit" : "unknown",
      urgency: "unknown",
    };
  }
}

async function fetchMetricPoints(
  metric: AnalyticsMetric,
  startUtcMs: number,
  endUtcMs: number,
  env: string,
): Promise<EventPoint[]> {
  if (endUtcMs <= startUtcMs) return [];

  const zsetKey = analyticsSetKey(metric, env);
  const metaKey = analyticsMetaKey(metric, env);

  // Half-open [startUtcMs, endUtcMs) over integer millisecond scores.
  const rawRange = await redis.zrange<(string | number)[]>(
    zsetKey,
    startUtcMs,
    endUtcMs - 1,
    { byScore: true, withScores: true },
  );

  if (!Array.isArray(rawRange) || rawRange.length === 0) return [];

  const pairs: Array<{ member: string; timestampMs: number }> = [];
  for (let i = 0; i + 1 < rawRange.length; i += 2) {
    const member = String(rawRange[i]);
    const timestampMs = Number(rawRange[i + 1]);
    if (
      member &&
      Number.isFinite(timestampMs) &&
      timestampMs >= startUtcMs &&
      timestampMs < endUtcMs
    ) {
      pairs.push({ member, timestampMs });
    }
  }

  if (pairs.length === 0) return [];

  const metaByMember = new Map<string, unknown>();
  for (let i = 0; i < pairs.length; i += HMGET_CHUNK_SIZE) {
    const chunk = pairs.slice(i, i + HMGET_CHUNK_SIZE).map((p) => p.member);
    const metaResult = await redis.hmget<Record<string, unknown>>(
      metaKey,
      ...chunk,
    );
    if (metaResult && typeof metaResult === "object") {
      for (const [k, v] of Object.entries(metaResult)) {
        metaByMember.set(k, v);
      }
    }
  }

  return pairs.map(({ member, timestampMs }) => {
    const parsed = parseRawMeta(metric, metaByMember.get(member));
    return {
      metric,
      timestampMs,
      placement: parsed.placement,
      urgency: parsed.urgency,
    };
  });
}

export function aggregateForTimezone(
  points: EventPoint[],
  from: string,
  to: string,
  timeZone: string,
): TimezoneReportBlock {
  const bounds = getLocalDateBoundsUtc(from, to, timeZone);
  const dates = enumerateDates(from, to);

  const dailyByDate = new Map<string, DailyAnalyticsRow>();
  for (const date of dates) {
    const dayBounds = getLocalDateBoundsUtc(date, date, timeZone);
    dailyByDate.set(date, {
      date,
      startUtcIso: dayBounds.startUtcIso,
      endUtcIso: dayBounds.endUtcIso,
      totals: createEmptyTotals(),
      byPlacement: createEmptyPlacementBreakdown(),
    });
  }

  const totals = createEmptyTotals();
  const byPlacement = createEmptyPlacementBreakdown();
  const byUrgency = {
    enquiry_referred: createEmptyUrgencyCounts(),
    payment_completed: createEmptyUrgencyCounts(),
  };

  for (const point of points) {
    if (point.timestampMs < bounds.startUtcMs || point.timestampMs >= bounds.endUtcMs) {
      continue;
    }
    const localDate = getLocalDateString(point.timestampMs, timeZone);
    const dayRow = dailyByDate.get(localDate);
    if (!dayRow) continue;

    totals[point.metric] += 1;
    byPlacement[point.placement][point.metric] += 1;
    dayRow.totals[point.metric] += 1;
    dayRow.byPlacement[point.placement][point.metric] += 1;

    if (
      point.metric === "enquiry_referred" ||
      point.metric === "payment_completed"
    ) {
      byUrgency[point.metric][point.urgency] += 1;
    }
  }

  return {
    timeZone,
    startUtcIso: bounds.startUtcIso,
    endUtcIso: bounds.endUtcIso,
    totals,
    byPlacement,
    byUrgency,
    daily: dates.map((d) => dailyByDate.get(d)!),
  };
}

export async function getAnalyticsSummary(params: {
  from: string;
  to: string;
  preset: AnalyticsPreset | null;
  includeBackfill?: boolean;
  env?: string;
  now?: Date;
}): Promise<AnalyticsSummaryResponse> {
  const env = params.env ?? getAnalyticsEnvironment();
  const now = params.now ?? new Date();

  const sydneyBounds = getLocalDateBoundsUtc(
    params.from,
    params.to,
    PRIMARY_TIMEZONE,
  );
  const istBounds = getLocalDateBoundsUtc(
    params.from,
    params.to,
    COMPANION_TIMEZONE,
  );

  const unionStartMs = Math.min(sydneyBounds.startUtcMs, istBounds.startUtcMs);
  const unionEndMs = Math.max(sydneyBounds.endUtcMs, istBounds.endUtcMs);

  const [metricPointsList, backfill] = await Promise.all([
    Promise.all(
      ANALYTICS_METRICS.map((metric) =>
        fetchMetricPoints(metric, unionStartMs, unionEndMs, env),
      ),
    ),
    params.includeBackfill === false
      ? Promise.resolve(null)
      : readManualBackfillSnapshot(env),
  ]);

  const allPoints = metricPointsList.flat();

  return {
    schemaVersion: 1,
    environment: env,
    generatedAtUtc: now.toISOString(),
    range: {
      from: params.from,
      to: params.to,
      preset: params.preset,
    },
    primary: aggregateForTimezone(
      allPoints,
      params.from,
      params.to,
      PRIMARY_TIMEZONE,
    ),
    companionIst: aggregateForTimezone(
      allPoints,
      params.from,
      params.to,
      COMPANION_TIMEZONE,
    ),
    backfill,
  };
}

function escapeCsvCell(value: string | number): string {
  let str = String(value);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

export function formatSummaryAsCsv(summary: AnalyticsSummaryResponse): string {
  const lines: string[] = [
    "source,timezone,date,window_start_utc,window_end_utc,metric,placement,count",
  ];

  const pushBlock = (block: TimezoneReportBlock) => {
    for (const day of block.daily) {
      for (const metric of ANALYTICS_METRICS) {
        for (const placement of ANALYTICS_READ_PLACEMENTS) {
          const count = day.byPlacement[placement][metric];
          if (count === 0) continue;
          lines.push(
            [
              "live",
              block.timeZone,
              day.date,
              day.startUtcIso,
              day.endUtcIso,
              metric,
              placement,
              count,
            ]
              .map(escapeCsvCell)
              .join(","),
          );
        }
      }
    }

    for (const metric of ANALYTICS_METRICS) {
      lines.push(
        [
          "live_total",
          block.timeZone,
          `${summary.range.from}..${summary.range.to}`,
          block.startUtcIso,
          block.endUtcIso,
          metric,
          "all",
          block.totals[metric],
        ]
          .map(escapeCsvCell)
          .join(","),
      );
    }
  };

  pushBlock(summary.primary);
  pushBlock(summary.companionIst);

  if (summary.backfill) {
    const b = summary.backfill;
    for (const metric of ANALYTICS_METRICS) {
      const value = b.counts[metric];
      if (typeof value !== "number") continue;
      lines.push(
        [
          "manual_backfill",
          b.window.timeZone,
          `${b.window.from}..${b.window.to}`,
          b.window.startUtcIso ?? "",
          b.window.endUtcIso ?? "",
          metric,
          "unsplit",
          value,
        ]
          .map(escapeCsvCell)
          .join(","),
      );
    }
  }

  return `${lines.join("\n")}\n`;
}
