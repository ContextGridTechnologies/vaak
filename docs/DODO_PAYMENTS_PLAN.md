# Vaak · Dodo Payments launch plan

**Local Test Mode evidence.** The local FastAPI checkout route issued a Dodo-hosted session for a synthetic pilot. Dodo reported one successful USD 5 test payment with zero tax. The reconciliation worker recovered it through the provider API without a webhook. Disposable PostgreSQL recorded one ledger entry for 30,000,000 ms (500 credits). No money moved. Signed deliveries were exercised with fixtures only.

**Desktop and website.** The website requests only `vaak://account/credits`. No account data or prices cross the link. The desktop opens Account and retains its existing Google sign-in flow. The checkout requires a user action. Frontend tests exercise cold and warm navigation. Browser previews use fixture account data. Test the installed protocol handler and real desktop session before release.

**Terms.** Dodo rejected hosted consent without brand terms configured (422). Test Mode currently uses a local checkbox for terms and refunds. No shared brand change was made. Before public release configure the approved brand, enable required acceptance at checkout, store policy evidence and verify failure paths.

**Scope before public sales.** Confirm actual hosted URLs, terms, billing-country restrictions before charge, single-use checkout recovery, taxes and webhook payloads in Test Mode. Verify merchant approval and the live contract separately. Gate B describes the target design. The sandbox uses two tables, stores payment totals on the order, and tracks refund deltas in the ledger. Policy version capture, payout reconciliation, operator review tooling, live credentials and live UI remain release work. Never enable production by changing only the flag.

## Launch contract

| Decision | First release |
|---|---|
| Offer | One-time USD packs of 500 ($5), 1,100 ($10) and 2,500 ($20) credits. Bonuses are included in these totals. Quantity one. No auto-renewal, coupons, regional discounts, stored card charging or subscription. |
| Consumption | 1 credit per minute of successful managed dictation, billed in whole seconds rounded up per recording. 30 seconds costs 0.5 credits. Keep 30,000,000 ledger units per pack and 60,000 per credit. Use the ledger for balances and integer arithmetic for debits. |
| Future features | Meetings and summaries need their own published, versioned rates before charging. Never change existing balances or reprice completed work. |
| Countries | Default to supported non-India billing countries. India sales and INR deferred. USD-only worldwide including India is a separate explicit decision, subject to provider confirmation. |
| Distribution | Start with the signed-in desktop app opening hosted checkout in the system browser. Keep the website informational until there is an authenticated purchase flow. Verify Store channel rules separately before enabling external checkout there. |
| Taxes | Proposed $5 base price plus applicable tax disclosed before payment. Match the configured product tax mode in Dodo, checkout, site and receipts. If tax-inclusive pricing is selected instead, change the expectations and copy together. |
| Scope | No automatic access grants, no transfer or cash-out of credits, no second wallet with Dodo. Pilot buyers must already be able to spend the credits. |

### Country and currency are independent

1. Ask for billing country before opening checkout. A trusted edge country hint may preselect a country if origin access and header provenance are controlled. Let the customer correct it. Ignore self-supplied forwarding headers, Google locale, keyboard language, timezone and IP as proof. No geolocation permission needed.
2. Server validates ISO 3166-1 alpha-2 against a versioned allowed list intersecting [Dodo buyer countries](https://docs.dodopayments.com/miscellaneous/list-of-countries-we-accept-payments-from), approved business markets and rollout policy. Reject IN, unknown or unsupported values before session creation. Show “Paid top-ups are not available in your billing country yet. You can still use your own provider.”
3. Set the Dodo product currency to USD in both modes. Disable Adaptive Currency, localized pricing and currency choice. Set feature_flags.allow_currency_selection and feature_flags.allow_discount_code to false. No discount codes in the request. [Adaptive Currency](https://docs.dodopayments.com/features/adaptive-currency) documents that billing_currency is ignored when adaptive conversion is disabled. Verify the actual currency in checkout, the payment and receipt. Card issuer conversion and merchant payout currency are separate.
4. Prefill the selected billing country and let Dodo collect required billing fields and handle tax and fraud checks. Confirm the **final billing country** with Dodo. Documented checkout fields alone do not prove a country block. Ask Dodo for a supported pre-charge restriction and test changing country to IN after opening checkout. **If a prohibited buyer can still pay, do not open public sales under this policy.** Do not substitute IP blocking or silently keep a customer's money.
5. Unexpected paid country, product, account or currency mismatch goes to manual review. Stop new checkouts if systematic, notify support and resolve promptly through the processor, including refund where required. An international customer travelling in India is assessed on billing country, subject to provider risk rules.

## Gate A · Merchant and website readiness

- [ ] Confirm approved domains, identity, bank details and live payment status in [Verification](https://docs.dodopayments.com/miscellaneous/verification-process). For an Indian sole proprietor the documented split is Individual without GSTIN and Registered Entity with GSTIN. Match bank holder name and enter PAN directly in the provider form when requested. Keep IDs, selfies and bank documents out of chat, Git, analytics and app storage.
- [ ] Retain provider confirmation of eligibility for prepaid, non-transferable usage of Vaak's own software under its [acceptance policy](https://docs.dodopayments.com/miscellaneous/merchant-acceptance). Confirm USD presentment, country controls, refund handling, supported Indian payout account, fees, FX, payout records and remittance evidence. Have the CA confirm seller versus reseller invoice flow, Indian income and GST treatment and any export documentation before live sales.
- [ ] Supply a short product walkthrough, download link, account access instructions and a demo with test credits. Review [pricing](https://vaak.dev/#pricing), [terms](https://vaak.dev/terms.html), [refunds](https://vaak.dev/refunds.html), [privacy](https://vaak.dev/privacy.html) and [support](https://vaak.dev/support.html). Publish accurate operator identity, monitored private billing contact and any required grievance information. Verify delivery and replies. Public GitHub issues are unsuitable for invoices.
- [ ] Update the pilot-only privacy text before accepting payment. Describe Dodo, data shared, retention, customer rights and support. State tax treatment, delivery timing, failed purchases, refund exceptions and actual expiry policy. Show final-sale terms and mandatory rights before checkout. Record the versions shown. Keep pending purchases disabled until approved.
- [ ] Create separate Test and Live products, one-time USD prices of 500, 1,000 and 2,000 **cents** respectively. Disable automatic fulfillment that duplicates the Vaak ledger. Verify product ID, tax category, price, quantity, mode, correct business and receipt branding. Keep a dated redacted screenshot or dashboard reference for each.

**Question to send Dodo support after owner approval**

> Vaak is an Indian developer's desktop dictation product. We sell one-time packs of 500, 1,100 and 2,500 non-transferable credits for USD 5, 10 and 20 respectively, redeemable only for our own app services. Credits have no cash value. Dictation uses one credit per minute. Can this account offer this SKU to supported non-Indian billing countries in USD only? How can we prevent Indian billing addresses at hosted checkout before capture, including if the buyer edits the address? Please confirm product eligibility, tax mode, payout documentation for India and the correct refund and dispute process.

## Gate B · Configuration and code changes

The local column is implemented. The production column is the intended release configuration. Only Test Mode is accepted today.

| Setting | Local sandbox | Production |
|---|---|---|
| PAYMENTS_ENABLED | Initially false, then true on local API only | Default false. Controls new orders only. |
| DODO_MODE | test | live |
| DODO_API_KEY, DODO_WEBHOOK_SECRET | Test key and signing secret for the actual test endpoint in a local secret store or process environment | Distinct Key Vault secrets via managed identity. Keep webhook verification available during rollback. |
| DODO_PRODUCT_ID_1100, DODO_PRODUCT_ID_2500 | Optional distinct Test product IDs. Omit either to hide that pack. | Separate Live products after approval |
| DODO_BUSINESS_ID, DODO_PRODUCT_ID | Business and 500-credit product IDs | Approved live IDs in backend configuration |
| BILLING_ALLOWED_COUNTRIES, BILLING_PILOT_USER_IDS | Small explicit test sets | Approved allowlist and staged cohort. Empty means closed. |
| PUBLIC_BASE_URL, DATABASE_URL | Loopback API and dedicated local PostgreSQL sandbox | Existing HTTPS API and Key Vault database reference |
| VITE_CLOUD_BASE_URL | Process-only loopback URL for dev build | Public API URL at desktop build time. No Dodo keys in desktop or website. |

Select the provider endpoint from a fixed mode map, https://test.dodopayments.com or https://live.dodopayments.com. Reject mixed-mode configuration at startup. Never send an API key to a configurable redirect. New order creation may be disabled while settlement, webhook reads and reconciliation stay operational.

### Checkout and delivery sequence

1. Add authenticated eligibility and offer data under /v1/billing using AccountDep in apps/backend/src/vaak_backend/api/routers. Keep /v1/capabilities global. Share the transcription service's eligibility checks for managed access, active account, pilot, holds and country. Allow a zero-balance buyer to top up. Exclude BYO-only and incompatible old clients. Surface a reason when purchase is unavailable.
2. POST /v1/billing/checkouts accepts pack ID, billing country and an Idempotency-Key UUID. Resolve the account from auth. Encode the server price from domain/policy.py, immutable pack version, quantity and terms version. Never trust a client-supplied balance, price, buyer ID or arbitrary redirect. Enforce purchase caps, one open order per buyer/pack and rate limits.
3. Persist order and commit before external calls. Send POST /checkouts with provider product ID, quantity 1, opaque order reference in metadata, fixed HTTPS return/cancel pages and a stable order-derived [idempotency key](https://docs.dodopayments.com/api-reference/idempotency). Same key and payload returns the original order. Changed inputs conflict. After ambiguous creation, retry with identical parameters inside Dodo's 24-hour key window. Beyond it reconcile first. Never blindly create a second session.
4. Store session ID. Require a valid HTTPS [hosted checkout URL](https://docs.dodopayments.com/developer-resources/checkout-session). Validate exact provider hosts for the mode in Rust, forbid credentials, unexpected ports and arbitrary renderer URLs. Launch via native browser opener. Do not send credentials, order secrets or account details through the return URL. Browser return says “Checking payment”. Closing or cancelling a browser does not decide the transaction.
5. POST /v1/billing/webhooks/dodo accepts bounded raw bytes. Verify the original bytes plus webhook-id, webhook-timestamp and webhook-signature with the official verifier and endpoint secret before parsing. Enforce timestamp tolerance, correct mode and business. Durably enqueue verified event identifiers with a unique event key, then acknowledge promptly. Return non-2xx on invalid signatures or persistence failure. Acknowledge already stored duplicates. Never log raw payloads.
6. A durable worker claims events with leases, bounded backoff and a review queue. Fetch [payment details](https://docs.dodopayments.com/api-reference/payments/get-payments-1) using the server key outside database locks. Confirm succeeded status, business, session-order binding, cart and quantity, USD, subtotal, taxes, final total, refund and dispute state. Missing proof requires reconciliation. Email, return pages and metadata alone cannot establish ownership.
7. Under a consistent transaction lock order, use service/wallet.py lock_account and apply_entry on the **same connection** as payment state and processed marker. Keep a stable reason and unique operation key. Do not call grant(), which opens another transaction. One successful purchase adds 30,000,000 units exactly once. Two distinct successful payments for one order require a duplicate-charge review and remedy. Recover a missed event by running the same reconciler.
8. GET /v1/billing/orders/{id} is owner-only. Desktop polls briefly with backoff on return and refreshes wallet and usage on focus and restart. Stop on sign-out. Pending stays recoverable with a support reference and no second charge prompt. Show paid only after commit. Native changes span src-tauri/build.rs, capabilities/main.json, src/commands/mod.rs, src/lib.rs and src/cloud.rs. UI changes span src/lib/tauri/cloud.ts, ManagedAccount.tsx and AccountProvider.tsx.

## Records, consistency and privacy

Use additive Alembic tables and unique constraints in domain/models. Include provider mode and business scope on all provider identifiers. Add a diagram and update docs/MANAGED_CLOUD_DATABASE.md with the implementation.

| Record | Fields and invariants |
|---|---|
| Order | Internal UUID, account FK, unique user + idempotency key, request fingerprint, immutable SKU, units, cents, USD, country selection, policy and rate versions, accepted time, eligibility decision, session ID, state, expiry and timestamps. Encrypt any short-lived checkout URL needed for retry and purge at expiry. |
| Payment | Unique payment ID, order FK, provider customer reference, verified billing country, product and quantity, subtotal, discount, tax, gross, currency, invoice reference, processing and settlement status, paid time, ledger reference. Separate settlement currency, fee, FX and payout ID when supplied. Permit multiple attempts but a single fulfilled order. |
| Event inbox | Unique webhook ID, event type, object ID, provider time, received time, payload digest, attempt count, lease, next attempt, safe error code, processed time. Keep only the minimum fields needed to refetch authoritative state. |
| Adjustments | Refund or dispute ID, payment FK, amount, status, timestamps, effective cumulative amount and units reversed, ledger operation key, reason and audit actor. Preserve history. |
| Finance reconciliation | Daily gross, tax, refunds, fees, chargebacks, settlement and bank payout differences. Keep invoice references with finance, restrict access and document retention with the CA. |
| Operations | Correlation ID, stage, country code where needed, duration and error class. No payment URL, PAN, CVV, UPI identifier, raw email, full address, raw IP, audio, transcript, secrets, bearer tokens or webhook bodies in logs or marketing analytics. |

Dodo collects card and billing details on its hosted page. Reuse existing account email only when required and disclosed. Store references rather than duplicating the address. Restrict financial tables to billing roles, keep immutable entries append-only and check both migrations and infra/bootstrap.py reruns. Test backup restoration with reconciliation before processing resumes.

**Payment state** — created → checkout open → pending → paid → credited. Keep payment attempts separate from the order. Failed, cancelled and expired attempts grant zero. A delayed authoritative success must still reconcile. Never downgrade paid state from an older event.

**Refunds and disputes** — handle payment.succeeded, payment.failed, payment.cancelled, refund.succeeded, refund.failed and the applicable [dispute events](https://docs.dodopayments.com/developer-resources/webhooks/intents/webhook-events-guide). Verify the final event list against the pinned SDK. Freeze affected spend on an open dispute. On a win release only the dispute hold, preserving unrelated holds. On confirmed loss or refund, post compensating ledger entries. For partial refunds, compute the cumulative target from the verified refunded product principal excluding tax relative to original principal. Use integer floor, cap at pack units and reverse only the delta. A full reversal always removes the entire pack. If the principal allocation is unclear or overlaps a dispute, reconcile before debiting. Never double reverse. If credits were spent, show zero spendable when negative and route to review. Do not change existing reservations underneath an in-flight dictation.

## Gate C · Local test runbook

### Before Dodo approval

- Pin the reviewed SDK and lock dependencies. Use local-only test users, mocked OAuth and a fake payment adapter or signed fixtures. Never copy production users or credentials. First cover the state machine, SQL constraints, webhook verification and app navigation with deterministic tests.
- From apps/backend, use a disposable PostgreSQL instance on loopback. Give TEST_DATABASE_URL a dedicated database ending in _test. Unit tests reset tables. Use an entirely separate DATABASE_URL for the persistent Dodo sandbox so webhook retries survive resets. Check host and database name before every migration.
- Run the following commands from this checkout. Use isolated development settings. Ensure the frontend and Rust build inherit the same process-scoped dev API origin.

```powershell
# Terminal 1, apps/backend
uv sync --frozen
uv run --frozen ruff check .
uv run --frozen ruff format --check .
uv run --frozen python -m unittest discover -s tests -v
# Stop if integration tests were skipped or a database points outside the sandbox.
uv run --frozen python -m alembic upgrade head
uv run --frozen python -m uvicorn vaak_backend.main:app --host 127.0.0.1 --port 8000 --no-access-log --no-proxy-headers
```

### Local prerequisites

1. Use an empty, dedicated PostgreSQL database such as `vaak_sandbox` on 127.0.0.1 with the asyncpg driver. No query parameters. Keep the destructive unit-test database separate. Set APP_ENV=development, PUBLIC_BASE_URL=http://127.0.0.1:8000 and the local DATABASE_URL before Alembic. Follow the [backend login guide](../apps/backend/README.md) with a test Supabase project. Initially leave billing off with no Dodo secrets. Sign in once and obtain the local Vaak user UUID.
2. Set MANAGED_ENABLED=true, a test ASSEMBLYAI_API_KEY, a small positive DAILY_PROVIDER_BUDGET_USD and the same local UUID in PILOT_USER_IDS and BILLING_PILOT_USER_IDS. Set BILLING_ALLOWED_COUNTRIES=US initially. The sandbox permits US, GB, CA, AU, DE and FR. Never infer the country from Google locale.
3. Configure one fixed one-time USD 5 product with tax added separately and set the Test brand Terms URL before requiring acceptance. Use the matching business and product IDs. Subscribe to payment, refund and dispute notifications. Start the relay below and inject both Test secrets into the backend environment only. Restart the API with PAYMENTS_ENABLED=true. Keep CLI login separate. If the provider rejects loopback returns or changes the link shape, stop and update the test integration before proceeding.
4. Open Managed Account in the debug desktop. Select a test country and open test checkout. Confirm exactly one 30,000,000 ms wallet delta. Restart during pending checkout and verify status recovery before retrying. To stop new orders, restart with PAYMENTS_ENABLED=false and retain the Test credentials until events drain. Review orders marked review and unprocessed events with 12 attempts before retiring the environment. Never manually mark a payment successful.

### Dodo Test Mode

1. In Test Mode create the matching product and limited test key. Set up a test webhook endpoint with the relevant events. The [Dodo CLI](https://docs.dodopayments.com/developer-resources/sdks/cli) listener can create a relay endpoint automatically. Use the signing secret of that endpoint. Configure the CLI and service separately, without echoing keys.
2. Run the listener in a separate terminal. Check webhook delivery status and endpoint identity. The CLI can reserialize JSON. If signatures fail, compare hashes and use a temporary HTTPS route forwarding **only** this webhook path with byte preservation, or isolated HTTPS staging. Keep verification enabled. Remove temporary routes and revoke test-only credentials after the run.
3. Use registered sandbox return/cancel URLs. If loopback return is disallowed, use a dedicated approved test landing page with no tokens. Do not expose the entire API or DB. Test checkout in a clean browser with provider test payment methods. Do not enter a real card.
4. Trigger events for handler testing, then do a complete hosted Test Mode transaction. Synthetic webhook triggers alone cannot prove payment lookup, tax, account attribution or credit delivery.

```powershell
# Terminal 2, choose Test Mode at login
dodo login
dodo wh listen http://127.0.0.1:8000/v1/billing/webhooks/dodo

# Terminal 3, repository root
node apps/website/verify.mjs
npm run typecheck
npm run lint
npm run test
$env:VITE_CLOUD_BASE_URL = 'http://127.0.0.1:8000'
npm run tauri:dev
```

### Acceptance matrix

Record the build SHA, UTC time, mode, redacted order reference, expected and actual balances and outcome for each case. Initial status of every billing test is **pending**.

| Test | Pass condition |
|---|---|
| US, UK and another supported non-USD market | Hosted page, API and receipt remain USD. Verify tax and final price, including an overseas card. |
| IN, unknown, unsupported and edited country | Reject before payment. VPN or locale cannot override billing country. Test both switching directions and unavailable controls. |
| Disabled flag, hold, non-pilot, expired session, another user | No checkout or foreign order access. Eligible zero balance can buy. |
| Success then 30 seconds of synthetic dictation | Zero → 500 → 499.5 credits, 29,970,000 units remaining, one purchase entry, one usage debit, no hold. |
| Double click, timeout, 409, refresh and app restart | One order and session. Pending resumes after restart. Missing/expired provider key window reconciles first. |
| Decline, abandoned checkout, browser success spoof, missing webhook | No unverified grant. Recover a real paid order without asking for another payment. |
| Invalid signature, stale timestamp, wrong mode or origin, altered cart | Reject invalid requests. Quarantine mismatched payments with alert. No credit. |
| Same event replayed 20 times, concurrent events with different IDs, webhook before session save | Exactly one grant. SQL constraints hold under concurrent updates. No stranded payment. |
| Worker crash before and after commit, out-of-order success and refund | Safe retries, durable recovery and correct final ledger. |
| 50% principal refund twice delivered, full refund, dispute win/loss, refund after spend | One half reversal of 250 credits, full reversal capped at 500. No duplicate debit or negative spendable balance. |
| Sign-out mid-payment, second account, offline return, expired link | Credit belongs to original buyer, private history isolated, receipt reachable through authenticated flow. |
| DB upgrade, rollback, bootstrap rerun, secrets rotation, outages | Readiness healthy across supported revisions. Reconciliation restores balances. No sensitive data in logs. |

## Gate D · Release and marketing

1. **Compatibility release.** The original deployment requires 0002_supabase. This code accepts 0002_supabase only without billing configuration and requires 0003_billing for the sandbox. The normal deployment migrates first. Stage a separate bridge release without migration 0003 before applying it in a later release. Test actual schema and privilege checks. Keep its digest as rollback target.
2. **Billing release, closed.** Rehearse on disposable PostgreSQL, deploy additive migrations, API and worker with checkout off. Verify existing login, wallet, dictation, maintenance and new endpoint health. Wire production secrets and [signed webhooks](https://docs.dodopayments.com/developer-resources/webhooks). Separate release approval from PR merge. Do not reuse Test IDs or replay a test event into live.
3. **Client release.** v0.1.17 predates the minute-based credit display. Ship the updated compatible desktop separately. Verify actual installer setup, upgrade and sign-in. Avoid selling through old clients showing the earlier units. Publish accurate price and private support details. Keep checkout off until approval.
4. **Approved live canary.** After merchant approval, sandbox evidence, country enforcement and explicit launch authorization, enable one eligible external test buyer in an allowed market. Verify a legitimate payment, delivery, receipt, usage and reconciliation. No fabricated address, self-payment or unapproved refund. Verify payout separately on the provider schedule.
5. **Widen and market.** Start with invited customers. Proposed gate before broader marketing is 24 hours of clean reconciliation after a successful live sale, no unexplained duplicates, no paid-but-uncredited order, healthy login and working support. Only then remove pilot labels for supported customers. Track checkout starts, paid orders, first use and repeat purchases in aggregate. Keep optional analytics consent separate.

**Operations.** Dashboard counts for created, paid, credited, failed, duplicate and refunded orders, webhook verification failures, oldest pending job and p95 paid-to-credit latency. Proposed targets are p95 under 60 seconds and alerts for any paid order uncredited after five minutes, wrong currency, ledger mismatch or duplicate grant. Reconcile open orders every five minutes and compare daily provider payments, refunds, fees and payouts with the ledger using overlapping cursors. Assign engineering to delivery and replay, support to customer communication, finance to payout and tax reconciliation.

**Rollback.** Close new checkout sessions first and disable new purchase links. Keep webhook verification, settlement, order reads and reconciliation available for outstanding orders. Reconcile open sessions and preserve audit records. If reverting to a bridge without billing handlers, keep the compatible billing worker and webhook endpoint separately available or durably queue deliveries before routing back. Never downgrade a live ledger or erase posted entries. Resume only after a replay drill and zero unexplained differences.
