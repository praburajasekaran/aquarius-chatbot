# Ask Banjo durable count tracking

Ask Banjo persists four non-PII server-side conversion counts in Upstash Redis with no expiry and archives monthly aggregate snapshots to private Vercel Blob.

## Tracked metrics

| Metric | Server hook | Dedupe key (SHA-256) | Redis sorted set | Stored metadata |
| --- | --- | --- | --- | --- |
| `chat_started` | `POST /api/chat` (`src/lib/chat-starts.ts`) on first nonblank visitor message | `sha256(sessionId)` | `analytics:chat-starts:${env}` | `placement` (pre-deploy rows read as `legacy_unsplit`) |
| `enquiry_referred` | `selectUrgency` (`src/lib/tools/select-urgency.ts`) after `createIntake` | `sha256(sessionId)` | `analytics:v1:${env}:enquiry_referred` | `placement`, `urgency` |
| `payment_completed` | `handleIntakePaid` (`src/lib/intake/handle-paid.ts`) after atomic claim | `sha256(sessionId)` | `analytics:v1:${env}:payment_completed` | `placement`, `urgency` |
| `appointment_booked` | HMAC-verified `POST /api/webhooks/calendly` on `invitee.created` | `sha256(invitee.uri)` | `analytics:v1:${env}:appointment_booked` | `placement` |

Each write runs an atomic Lua `EVAL` (`ZADD NX` + `HSET` on first insert) storing canonical UTC epoch milliseconds and closed-enum metadata only. No chat text, names, emails, phone numbers, raw URLs, or raw session IDs are stored in analytics records.

Production (`production`), preview (`preview`), and local development (`development`) use isolated key namespaces based on `VERCEL_ENV`.

## Placement attribution

`leadSourceUrl` is classified into a closed enum (`criminal_defence`, `main_site_criminal`, `main_site_other`, `other`, `unknown`) and cached for 30 days under `analytics:v1:${env}:session-placement:${sha256(sessionId)}` and `analytics:v1:${env}:attr-placement:${attrToken}`.

`sendClientInquiryEmail` appends a purpose-scoped opaque `utm_content=attr_<hash>` token to its Calendly link so email-resumed bookings retain placement attribution without exposing raw session IDs in Calendly URLs.

## Read-only summary API

`GET /api/analytics/summary` returns aggregate counts only (zero hashes or PII) with `Cache-Control: no-store`.

- Auth: `Authorization: Bearer <ANALYTICS_READ_TOKEN>` verified via `crypto.timingSafeEqual` (500 if unset, 401 on mismatch).
- Query parameters:
  - `from=YYYY-MM-DD&to=YYYY-MM-DD` (inclusive local dates, max 366 days) OR `preset=today|yesterday|last_7_days|last_30_days|this_month|last_month` (default `last_30_days`).
  - `format=json|csv` (default `json`).
  - `includeBackfill=true|false` (default `true`; returns any separate `source: "manual_backfill"` baseline in its own block without mixing it into live counts).
- Timezones: primary totals and daily rows use DST-aware `Australia/Sydney` half-open UTC bounds `[startUtcIso, endUtcIso)` with an `Asia/Kolkata` (IST) companion block.

## Monthly archive, monthly report, and weekly digest crons

- `GET /api/cron/analytics-archive` (`0 1 1 * *` UTC, `CRON_SECRET`): writes the previous completed Sydney month's non-PII aggregate JSON to private Vercel Blob at `analytics-archive/${env}/YYYY-MM.json`. `upload-cleanup` excludes `analytics-archive/` so archives are retained indefinitely.
- `GET /api/cron/analytics-monthly-report` (`30 3 1 * *` UTC / 9:00 AM IST on the 1st, `CRON_SECRET`): sends the client-friendly zero-PII monthly Ask Banjo analytics email for the previous completed `Australia/Sydney` calendar month with an `Asia/Kolkata` (IST) internal reconciliation footer.
  - Stays disabled by default unless `ANALYTICS_MONTHLY_REPORT_DELIVERY_ENABLED="true"` and `ANALYTICS_MONTHLY_REPORT_EMAIL` is set to an allowlisted internal review address (`prabu@paretoid.com`); never falls back to `FIRM_NOTIFY_EMAIL` or `ANALYTICS_REPORT_EMAIL`.
  - Deduplicates atomically per month via Redis `SET NX` (`analytics:v1:${env}:monthly-report-sent:${month}`, 45-day TTL), fails closed with HTTP `503` on Redis outage, and releases the lock on send failure.
  - Uses verified production deploy cutovers in `src/lib/analytics/coverage.ts` (`2026-10-20T16:18:10Z` for `chat_started`; `2026-12-15T06:02:36Z` for placement split, `enquiry_referred`, `payment_completed`, and `appointment_booked`) so pre-tracking and partial-month gaps never display as `0` and conversion rates compute only on full matching coverage. Overlapping `manual_backfill` snapshots render in a separate external-export note and are never merged into live totals.
- `GET /api/cron/analytics-report` (`0 0 * * 1` UTC, `CRON_SECRET`): weekly Sydney/IST Resend summary email. Delivery remains disabled by default (`ANALYTICS_REPORT_DELIVERY_ENABLED` must be `"true"` with a verified internal `ANALYTICS_REPORT_EMAIL`).

## Connect Google Analytics

In the host website's Google Tag Manager container, create a **Custom Event** trigger for `chat_started` and a **Google Analytics: GA4 Event** tag for `chat_started`. The first insertion schedules a Vercel Analytics `chat_started` event and sets `X-Chat-Started: 1`, which the iframe forwards to configured parent origins so both launchers push `{ event: "chat_started" }` to `dataLayer`.

The live website loads `https://aquarius-chatbot-nine.vercel.app/embed.js` from Vercel project `prj_pGC9O4sl9KcrqghtzmyGNoeg0yH0` in team `team_ss8RnktQSjAFOgEWny1K5wJ5`.

## Failure isolation

All analytics writes catch Redis errors, log a warning to `ops-events`, and fail open so analytics outages never block chat, intake, payment, or Calendly webhooks.
