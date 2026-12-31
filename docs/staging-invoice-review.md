# Invoice review staging checklist

Keep staging blocked until the operator authorizes an isolated synthetic run. A ready preview and a manual cron request are insufficient evidence.

## Before writing anything

- [ ] Record the exact draft SHA and immutable preview URL. Check that the deployment includes both the invoice migration and the retry fix.
- [ ] Record only non-secret project references for the built browser client, runtime worker and production. Require browser = worker = dedicated synthetic database, with a different reference from production. Check both VITE_SUPABASE_URL and SUPABASE_URL. Shared scope, hidden references or mismatched targets mean stop. Never decrypt, display or copy credentials.
- [ ] Confirm separate synthetic auth and empty synthetic storage. Confirm outbound network denial for email, push, WhatsApp, models, OAuth and webhooks. Use a local capture sink only. Do not point a production dispatcher at a preview.
- [ ] Verify explicit permission for the staging migration and a separate dispatcher targeting only that immutable preview. Confirm its identity, clock, cadence and disabled production access. Do not infer cadence from vercel.json or a deployment badge.

## Authorized staging only

- [ ] Review migration 20261227090000_invoice_review.sql against the isolated schema. Verify owner RLS, restricted RPC grants and invalidation of pending drafts on status or schedule changes. Check legacy canonical GUIDs and standard UUIDs. Reject malformed IDs before handlers run.
- [ ] Use two synthetic logins. A imports a vendor invoice with an explicit future WIB date and corrects the hour to 14.30. Record commitment ID, revision, check time and the corresponding 07:30 UTC instant. B must not read, edit, insert for A or invoke the worker RPC.
- [ ] Close all tabs before due time. Record a dispatcher-initiated request ID, scheduled time and actual worker timestamp. No draft before eligibility. At the first eligible run expect one persisted review. Observe two later scheduled attempts and confirm the same single draft, unchanged follow_up_at and zero outbound sends.
- [ ] Reopen Waiting as A. Confirm one editable draft, correct time, approved synthetic range only, and no internal cost in the external input or output. Mark received and reload. Expect zero drafts. Repeat with a correction after candidate selection and verify stale work cannot commit.
- [ ] Inject one invoice failure in the isolated adapter. Require invoiceFailures = 1, one ordinary sink event, no false success, successful retry and no duplicate during next_delivery_at cooldown.
- [ ] Retain sanitized counts and timestamps only. Remove synthetic fixtures and stop the isolated dispatcher under the approved cleanup plan. Keep live model evaluation, real phone push and production rollout separate.

## Reminder worker preflight (draft only)

Both build and runtime VERCEL_ENV must identify preview. Pin NANTI_PRODUCTION_REF
at build time from independently verified non-secret metadata. Build the browser
with VITE_SUPABASE_URL pointing at a fresh empty, synthetic-only project. Never
restore production data or scheduled jobs. At runtime require NANTI_SYNTHETIC_ONLY=1
and NANTI_SYNTHETIC_REF matching that project. Each supplied runtime URL must
match https://<ref>.supabase.co (optional trailing slash). Unknown targets stop
both normal and dry runs before client creation. Matching production scopes
retain the original production path.

Only in-app records and draft writes are enabled on the isolated route. This
guard cannot prove database contents, credential separation, network denial or
dispatcher isolation. Verify those separately before authorizing any request.
Dry runs read counts and cannot prove persistence or cadence.
