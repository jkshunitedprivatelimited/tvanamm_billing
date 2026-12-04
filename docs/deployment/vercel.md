# Vercel deployment

Deploy this repository as two Next.js projects. The application source and user manuals are in `main`; a successful Git push does not itself mean either application has been deployed.

## Projects

| Setting | Business workspace | Billing app |
| --- | --- | --- |
| Suggested project name | tvanamm-admin | tvanamm-billing |
| Root directory | apps/admin-web | apps/pos-web |
| Framework | Next.js | Next.js |
| Node.js | 22.x | 22.x |
| Build command | npm run build | npm run build |
| Include source files outside root directory | Enabled | Enabled |

Import the same GitHub repository twice, choose the intended team, and set each project's root directory. Keep the framework-managed output configuration: Vercel builds use `.next`; local admin production checks use `.next-production` to preserve the running development server. Shared code is in `packages/*` and dependencies use the root npm workspace lockfile.

See Vercel's [monorepo deployment documentation](https://vercel.com/docs/monorepos) and [outside-root source setting](https://vercel.com/docs/monorepos/monorepo-faq).

## Created production projects

The projects were created in the `jkshunitedpvtltd-7603s-projects` Vercel workspace with Node.js 22.x and source files outside the app root enabled. Vercel assigned these domains:

- Business workspace: `https://tvanamm-admin.vercel.app`
- Billing app: `https://tvanamm-billing-pi.vercel.app`

These are the configured production application URLs and allowed origins. A created project or assigned domain is not evidence of a successful deployment; confirm a Ready deployment and the health endpoints before use.

Git pushes authenticate as `TRINADHCREATOR`. New repository commits use that account’s GitHub no-reply identity. Vercel must also recognize the commit author through its GitHub login connection or appropriate team access; changing Git push credentials alone does not grant deployment permission.

## Environment configuration

Configure environment values privately in the intended Vercel projects. Never commit `.env` or paste secrets into the manual. Review `.env.example` and the runtime configuration before deployment.

Both apps need the appropriate database, identity and Supabase configuration:

- `DATABASE_URL` and `STOCK_DATABASE_URL`: separate runtime databases.
- `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`; `SUPABASE_JWKS_URL` if used.
- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`.
- `IDENTITY_TOKEN_SECRET`: preserve the existing shared identity secret for the existing database. Changing it without a migration plan can invalidate credentials.
- `NEXT_PUBLIC_ADMIN_WEB_URL` and `NEXT_PUBLIC_POS_WEB_URL`: the actual HTTPS deployment domains.
- `ALLOWED_ORIGINS`: the exact allowed HTTPS origins, comma separated. Do not retain localhost as the production application URL.

Configure feature-specific server settings where used:

- MSG91: `MSG91_AUTHKEY`, `MSG91_SMS_TEMPLATE_ID`, `MSG91_SENDER_ID`, `MSG91_OTP_VAR`; widget configuration only if that flow is used. Configure `SUPABASE_SEND_SMS_HOOK_SECRET` when using the Supabase SMS hook.
- AI: `GEMINI_API_KEY`, `ASK_JKSH_MODEL` on the admin application.
- Payments: `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` and the public key ID where the checkout requires it. Register the real callback/webhook address and verify payment status before launch.
- Stock event processing: the same `STOCK_EVENT_SECRET` (at least 32 characters) in both applications. Production refuses missing/short signing secrets before claiming events.
- Stock scheduler: `STOCK_SCHEDULER_SECRET` (at least 32 characters) on Admin. The existing Billing `pg_cron` job calls `POST /api/v1/stock/scheduled-cycle` every minute with its bearer token.
- Courier booking: a dedicated Shiprocket API user's `SHIPROCKET_EMAIL` and `SHIPROCKET_PASSWORD` on Admin. Keep booking disabled until the business has confirmed the products, pickup location, packaging and carrier acceptance.

Do not enable development OTP or insecure development authentication in production. Do not share production databases with integration tests or untrusted previews. Vercel supplies the production runtime environment; do not copy `NODE_ENV=development` from a local file.

See [Vercel environment-variable documentation](https://vercel.com/docs/environment-variables).

## Database and background processing

1. Check migration status using the correct production direct connections (`DIRECT_URL`, `STOCK_DIRECT_URL`).
2. Apply outstanding billing and stock migrations through a controlled release task. Do not run development seeds against production.
3. Deploy both web applications and configure the final application URLs.
4. The scheduled-cycle route runs monitored event processing, low-stock alerts and bounded courier tracking. It returns HTTP 503 when any worker fails. Check `stock.worker_status` and scheduler HTTP responses; a successful pg_cron invocation alone does not prove processing succeeded. The CLI workers remain available for deployments without the HTTP scheduler.
5. Apply additive Stock migrations `0017_inbox_retry_backoff.sql` and `0018_recipe_editor_drafts.sql` before deploying the event processor and mapped-recipe editor.
   Stock `0026_prepared_batch_posting.sql` (prepared bases), `0027_stock_order_refunds.sql` (order cancel/refund) and Billing `0044_stock_sync_results.sql` (Stock result consumer) are additive and must be applied before the code that uses them. Subscribe the Razorpay webhook to `refund.processed` and `refund.failed` in addition to `payment.captured`.
6. Apply `0028_courier_bookings.sql` before this release. It adds durable booking recovery and the courier worker status. Verify Billing `0036_refund_lines_unique.sql` is recorded and the constraint exists; do not edit previously applied migrations.
7. Arrange reconciliation and verify downstream Stock result/availability processing. The current `/api/v1/stock/relay` endpoint is an authenticated central-admin manual action, not a public cron endpoint. Do not replay the existing shared queue until its recipe versions and tracking start times have been reviewed.

Deploying the two Next.js applications does not automatically run these background tasks. Do not advertise live stock deduction or alerts until processing is verified. A Vercel cron invokes a configured HTTP route; it does not run an arbitrary persistent Node script. See [Vercel cron documentation](https://vercel.com/docs/cron-jobs).

### Stock pilot configuration

Keep `stock.events.enabled` scoped to `organizationId`, explicit `outletIds` and the reviewed `notBefore` cutoff. Do not widen it or replay historical sales when enabling the other features.

`stock.owner_portal.enabled` and `stock.alerts.enabled` both require `organizationId` and explicit `outletIds`. Owner access still requires matching franchise membership. Centrally owned outlets are managed by Central; enabling the flag does not assign a franchise owner. Staff counts use this same pilot scope and only accept items whose tracking has started. A count remains in review until approved. Counts require an online submission; purchases, wastage and preparation retain their existing offline queues.

Saving an opening quantity creates an out-of-stock alert at zero only if no rule exists. Existing limits are preserved. Opening quantities and higher reorder thresholds must come from the branch. Blank starting quantities are not interpreted as zero.

`stock.shipping.enabled` requires explicit `organizationId`, `outletIds`, `warehouseIds`, `itemIds` and `pickupLocations` arrays. Enable only after provider acceptance. Each dispatch gets one stable external reference. Retries reconcile the existing provider order and retain completed AWB, pickup and document steps. Each new parcel must use reviewed packed measurements and receiver details, including email. Shipment tracking is refreshed in bounded batches, at most once every five minutes per shipment. Returns, losses and delivery exceptions are flagged for review; courier status never performs a stock receipt, return adjustment or refund.

Production checkout requires live Razorpay credentials, a configured webhook secret and `stock.razorpay_live=true`. Test credentials can be used in local development for provider acceptance; they cannot fulfil live owner orders. Confirm real provider callbacks and refunds before activation.

## Verify the deployed applications

1. Open both HTTPS URLs and verify login and role-specific navigation.
2. Verify OTP delivery to an authorised account and owner invitation links using the production origin.
3. Confirm the owner sees only permitted outlets and the appropriate Help guide.
4. Register the intended billing device and verify the published menu.
5. Use an agreed test transaction to check receipt output, reports and any configured payment callbacks; record and handle that transaction explicitly.
6. Verify local purchase units, the linked expense, stock receipt, count approval and wastage with an agreed test procedure.
7. Confirm recipe-linked stock processing and low-stock notifications once the necessary recipe and item configuration exists.
8. Confirm recovery and offline behaviour on the actual billing device before relying on it during service.

Network printer endpoints on a private outlet LAN may not be reachable from Vercel. Verify the actual supported printer setup at the outlet rather than assuming a localhost printer connection works from a cloud server.
