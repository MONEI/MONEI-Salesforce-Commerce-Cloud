# MONEI cartridge for Salesforce B2C Commerce (SFRA) 2.0.0

Trello: https://trello.com/c/uvRyE6oj

## Overview

- Rewrite `MONEI-Salesforce` as 2.0.0. The 1.x cartridge never processed a MONEI payment in production: OpenSearch on 2026-11-30 shows 0 charges with User-Agent `MONEI/Salesforce` and 0 with an SFCC callback URL. It is also unsafe:
  - its callback places orders without a valid signature;
  - `Monei-placeOrder` marks any order paid from a browser form;
  - the amount comes from a hidden form field.

  2.0.0 performs no migration. It reuses the `MONEI_CARD` and `MONEI_BIZUM` method IDs and the `MONEI` preference group. The methods point to the new processor and retain their existing enabled state.
- SFRA 7.x stores take MONEI payments with card, Bizum, PayPal, Apple Pay / Google Pay, MB WAY and Multibanco. Every method works on the MONEI hosted page. Card, Bizum, PayPal and Apple Pay / Google Pay also work onsite with monei.js v3.
- Order status always comes from the MONEI API.
- Operations run from a Business Manager (BM) panel, or from a script API that an OMS or ERP job can call:
  - capture or cancel AUTH payments;
  - refund payments, in full or in part.
- Logged-in buyers are linked to a MONEI customer (shared Customers contract, v10) and can save cards in the SFRA wallet.
- "Connect with MONEI" provisions the keys. Manual keys stay possible.
- **Verification without an SFCC sandbox:**
  - unit tests with an in-memory `dw`;
  - a Node harness that runs the core cartridge against the real MONEI test API, with real signed callbacks.

  The SFRA storefront e2e is in `docs/plans/20261130-salesforce-monei-v2-sfra-e2e.md`. It is blocked until a sandbox exists.
- **Release:** `v2.0.0-beta.1` first. `v2.0.0` only after the SFRA e2e plan has run.

## Context (from discovery)

- **Repo:** `MONEI/MONEI-Salesforce`, public. The branch `fix/monei-flex` was squash-merged as https://github.com/MONEI/MONEI-Salesforce/pull/25 and holds nothing else. Task 1 deletes all 1.x files:
  - `cartridges/int_monei_sfra` (2.2k lines, no tests) and `cartridges/bm_monei` (empty);
  - `metadata_monei.zip` and `documentation/Integration_guide.docx`;
  - the ESLint 3, webpack 4 and sgmf-scripts 2 config.
- **MONEI API contract:** the table in `/home/dmitriy/Work/MONEI/SyliusMoneiPlugin/docs/plans/20261116-sylius-monei-v2.md` (Context, "MONEI API contract") applies unchanged.
  - The duplicate check per `orderId` never expires, and it blocks after AUTHORIZED or paid.
  - A decline ends the payment FAILED.
  - PENDING lifetimes and `expireAt`: PayPal, MB WAY and Multibanco keep `expireAt` while they are with the processor.
  - Cancel, capture and refund rules. A cancel is accepted only while the payment's operation is PENDING. With the processor, it answers 400 `The payment cannot be canceled`, even when `nextAction.type` still reads `CONFIRM` (payments-service `cancelPayment.ts:197`, `getPayment.ts:138-144`).
  - `nextAction` types.
  - A create can answer FAILED.
  - Callbacks:
    - one per payment, for SUCCEEDED, AUTHORIZED, FAILED, CANCELED and PAID_OUT;
    - none for EXPIRED, refunds, captures or voids;
    - up to 30 hourly retries;
    - a 3xx counts as a failure.

  Later findings:
  - The refund endpoint is idempotent on payment id plus amount for 3 s (Sylius e2e).
  - Error bodies are `{status, statusCode, message, requestId}`.
  - The OpenAPI has no "list payments by `orderId`" endpoint.
  - `CreatePaymentRequest` and `Payment` carry `metadata` and `expireAt`.
  - `paymentMethod.card.expiration` is in epoch seconds.
- **Callback signatures** (`common` `docs/plans/completed/20261112-signing-v2-webhook-secrets.md` and `20261112-integration-connect-plugins.md`):
  - The header is `MONEI-Signature: t=<s>[,v1=<hex>][,v2=<hex>…]`. `v1` can be missing. During a secret roll there can be two `v2` values.
  - `v1` is the HMAC of `<t>.<raw body>` with the account's `pk_` API key. `v2` uses the key's `mksec_` signing secret.
  - A revoked creating key, or a failed secret read, gives a `v1`-only header or no header. A Connect store does not hold the `pk_` key, so it cannot verify those.
  - The shared plugin contract picks the mode from the body's `livemode`. It then requires the fetched payment's `livemode` to match.
- **SFCC platform facts.** Research on 2026-11-30; sources in the brainstorm record. The Script API docs and public SFRA 6.1 and PSP cartridge copies are in `/tmp/sfcc-research/`. Items marked UNCONFIRMED are not checked.
  - **Versions:** SFRA is at 7.1.x. Compatibility mode 22.7 is the newest listed. `System.compatibilityMode` returns a Number: 2207 means "22.7". SFRA source is under NDA, so none of it may enter this repo.
  - **Payment hooks:**
    - `CheckoutServices-SubmitPayment` calls `app.payment.form.processor.<processor id lowercased>` (`processForm(req, paymentForm, viewData)`, `savePaymentInformation`). Without one, it falls back to `default_form_processor`.
    - It then calls `app.payment.processor.<id>`.`Handle(basket, paymentInformation, paymentMethodID, req)`.
    - `checkoutHelpers.handlePayments` calls `Authorize(orderNumber, paymentInstrument, paymentProcessor)`. On `error` it runs `failOrder(order, true)`.
  - **A cartridge's `hooks.json` loads only when its `package.json` has `"hooks": "./hooks.json"`.**
  - **Base PlaceOrder** (SFRA 6.1 `CheckoutServices.js:540-720`) runs in this order:
    1. refuses when `req.session.privacyCache.get('fraudDetectionStatus')` is set;
    2. validations (`basketValidationHelpers`, `app.validate.order`, addresses, totals, `validatePayment`, `calculatePaymentTransaction`);
    3. `createOrder`, then `handlePayments`;
    4. `app.post.auth` (`postAuthorization(handlePaymentResult, order, options)`): an `error` result is returned to the client as is, and the order is not failed;
    5. `app.fraud.detection` with the basket: `fail` runs `failOrder(order, true)` and sets `fraudDetectionStatus` in the privacy cache;
    6. `placeOrder`;
    7. saves a registered buyer's shipping addresses and resets `usingMultiShipping`.

    Default hook modules: `*/cartridge/scripts/hooks/validateOrder`, `postAuthorizationHandling`, `fraudDetection`; helpers `*/cartridge/scripts/helpers/hooks` and `basketValidationHelpers`; CSRF middleware `*/cartridge/scripts/middleware/csrf`.
  - **Base checkout client JS POSTs a form with `orderID` and `orderToken` to `continueUrl`.** It never navigates there with a GET. The PlaceOrder AJAX call is made with jQuery, which sends `X-Requested-With`.
  - **Locking:** optimistic only. Two parallel commits on one order: the later one throws. There is no lock primitive. `OrderMgr.placeOrder` returns a `Status`.
  - **`OrderMgr.failOrder(order, true)`** reopens the basket in the request's session. `BasketMgr.createBasketFromOrder` is for agent order editing only: the storefront cannot retrieve its basket, and an order made from it marks the original REPLACED. It is not used.
  - **"Limit Storefront Order Access":** in a storefront request whose session did not create the order, `getOrder(no)` and `searchOrders` on a non-CREATED order throw or log. `getOrder(no, orderToken)` is allowed. Jobs and BM are not storefront requests.
  - **`searchOrders`** queries Order attributes (`custom.<id>`) and returns at most 1000 orders; `processOrders(fn, query)` is the batch API for jobs, with no stated cap. Querying payment-instrument attributes is UNCONFIRMED, so MONEI state lives on the Order.
  - **Sessions** lose their privacy data 30 min after the last request (soft timeout).
  - **Customer delete:**
    - No hook fires on a BM delete or on `CustomerMgr.removeCustomer`.
    - The OCAPI `customer_list.customer.beforeDELETE` hook may run with no site (UNCONFIRMED).
    - SFRA has no shopper "delete account" route.
  - **Wallet:**
    - `PaymentInstruments-DeletePayment` (GET) removes the instrument in `route:BeforeComplete`, and `server.append` still sees it (Adyen's pattern).
    - The add-card form POSTs the raw card number to `PaymentInstruments-SavePayment`.
    - Wallet lists read the system card fields (`creditCardType`, `creditCardNumberLastDigits`, `creditCardExpirationMonth`/`Year`, `creditCardToken`).
  - **Services and request:**
    - `ServiceCredential` is read-only in script, and a service timeout is per profile.
    - `Site.setCustomPreferenceValue` works for password-type preferences (Adyen's BM save).
    - `request.httpHeaders` keys are lower case (Stripe reads `stripe-signature`).
  - **BM extension:** `bm_extensions.xml`, the cartridge on the BM path, and the module assigned to a role. CSRF: `dw.web.CSRFProtection.validateRequest()` on POST (Checkout.com's pattern).
  - **Jobs and custom objects:** jobs use `ExecuteScriptModule` steps. Custom object types support `retention-days`.
  - **Site import layout:**
    - `sites/<siteId>/payment-methods.xml` and `payment-processors.xml` (Adyen and Checkout.com use `sites/RefArch/`).
    - `jobs.xml` needs a `<context site-id>`.
    - Basket and order instruments are both `OrderPaymentInstrument`; there is no `BasketPaymentInstrument` type.
  - **Apple Pay domain file:** `server.prepend('Start')` on `RedirectURL` (KB 000391650). Mollie prints the file from a string.
  - **Errors at checkout:** base SFRA does not show a server-side error on `Checkout-Begin`. PSP cartridges add a template and JS for it.
  - **`dw-api-mock`** has no-op crypto and `Currency` stubs, and its npm name was hijacked. It is not used. SFRA cannot run locally.
  - **Template overrides:** every PSP cartridge on GitHub overrides `paymentOptionsTabs`, `paymentOptionsContent` and `paymentOptionsSummary.isml`.
  - **Distribution:** GitHub. The 2023 ISV onboarding guide lists a $0 partner fee (to confirm with Salesforce).
- **Models:**
  - Sylius v2 plans: `/home/dmitriy/Work/MONEI/SyliusMoneiPlugin/docs/plans/`.
  - Sylius Connect: `docs/plans/completed/20261126-sylius-connect-with-monei.md` in that repo.
  - Customers contract v8.2: `/home/dmitriy/Work/MONEI/MONEI-PrestaShop/docs/plans/20261105-monei-customers-api-contract.md`. Changes go through the WooCommerce thread.
  - Medusa e2e (cloudflared tunnel, key preflight, nightly CI): `/home/dmitriy/Work/MONEI/medusa-payment-monei/e2e`.
- **Broker** (`authorization-service`, `origin/master` 383f489, `src/broker/integrations.ts`):
  - Clients: woocommerce, prestashop, magento, sylius.
  - For SFCC BM URLs, `callbackProblem` returns `callbackDepth` (4 prefix segments), `callbackDot` and `callbackSegment` (`demandware.store`).
  - Adding a client touches:
    - `integrations.ts`, `integrationOffer.ts` and `integrationToken.ts`, plus a `@monei/common` bump;
    - common: `API_KEY_INTEGRATIONS`, `integrationKeyScopesOf`, the GraphQL enum;
    - account-service, appsync-service, a cognito-service route fixture, and dashboards `platformNames` (Sylius Connect plan, task 6).
  - The token endpoint needs a 35 s client timeout, because the broker Lambda times out at 25 s.
- **Sandbox:** none. Salesforce was asked on 2026-11-30 (Sergio Fernández, Sofía Barrera). A scheduled task in the brainstorm thread watches for the reply.

## Development Approach

- **Testing approach:** Regular (code first, then tests in the same task).
- **Task order:**
  - Complete each task before the next. All tests pass before the next task starts.
  - A task's tests never depend on a file that a later task creates.
  - Later tasks may extend `test/dw` and `test/stubs` with what they need.
- **The user's Rule 8 wins over this template.** A test must fail on a real bug that no other test catches. Each task names that bug next to the test. Not allowed:
  - tautological tests;
  - `.each` rows that do not change the branch taken;
  - "constructs without error" tests;
  - re-tests of a pure rule at a higher layer (the higher layer gets one wiring case);
  - tests of SFRA or `dw.*` behaviour itself.
- Expected values are literals from the spec (MONEI API, SFCC docs, RFCs), never computed from the code under test. Signatures are computed once outside the code (Python `hmac`) and pasted in.
- **No SFRA source in the repo**, apart from the payment-option and summary template overrides. Those follow the PSP cartridges' practice: copy only the markup the method branches need. SFRA modules are small hand-written stubs in `test/stubs/`, written from the documented surface, at their exact require paths: `server`, `*/cartridge/scripts/checkout/checkoutHelpers`, `*/cartridge/scripts/helpers/{basketCalculationHelpers,basketValidationHelpers,addressHelpers,hooks}`, `*/cartridge/scripts/hooks/{validateOrder,postAuthorizationHandling,fraudDetection}`, `*/cartridge/scripts/middleware/csrf`, `*/cartridge/scripts/util/collections`.
- **Server code uses only the language features compatibility mode 22.7 supports.** ESLint enforces this on `cartridges/*/cartridge/{controllers,scripts,models}`. Take the feature set from the SFCC "Compatibility Mode Changes" page. For example, arrow functions are supported since 21.2.
- Unit tests mock MONEI at the `dw/svc` layer. Only the harness e2e calls MONEI.
- **Never read, print or log:** `e2e/.env`, an API key, a signing secret, an OAuth `code` or verifier, a `paymentToken`, or buyer PII. Service log messages hold only the method, path, HTTP status and MONEI `requestId`.
- Each task that adds message keys adds them to the default bundle and to its translations: `monei` en/es/pt, `monei_bm` en/es.
- Update this plan when the scope changes.

## Testing Strategy

- **One in-memory `dw` (`test/dw/`)** serves unit tests and the harness:
  - real crypto on Node (`Mac`, `MessageDigest`, `Encoding`, `SecureRandom`);
  - a `Currency` table;
  - `System`, whose `compatibilityMode` returns 2207;
  - `OrderMgr` / `Order`, with a small query evaluator for the `searchOrders` syntax the cartridge uses, `processOrders` (calls the function once per match, no cap), and the "Limit Storefront Order Access" rule: in a request flagged as storefront, `getOrder(no)` on a non-CREATED order of another session throws `SecurityException`;
  - `Transaction`, with a test hook that runs a competing write before commit N and then makes that commit throw;
  - `BasketMgr`, `CustomerMgr` (profiles and wallet), `CustomObjectMgr`, `PaymentMgr`, `Site`, `HookMgr`, `Logger` (capturing), `URLUtils`, `Resource`, `Status`, `CSRFProtection`;
  - the `session` and `request` globals: `httpHeaders` with lower-case keys, `privacy`, `privacyCache`, `setLocale`.

  `dw/svc` is mocked in unit tests. In the harness it makes real HTTPS calls, synchronously (a worker thread plus `Atomics.wait`).
- **Unit tests** (`test/unit`, Vitest). The resolver maps:
  - `dw/*` to `test/dw`;
  - `server` to `test/stubs/server.js`;
  - `*/cartridge/...` along the cartridge path of the code under test, then `test/stubs`. Storefront code uses `int_monei_sfra:int_monei`; BM code uses `bm_monei:int_monei`.
- **Harness e2e** (`e2e/`, Playwright plus Node):
  - `test/harness/server.ts` is the one process that holds the in-memory `dw` state. It serves `/return` and `/notify` behind a cloudflared quick tunnel; each calls the same `int_monei` function as its SFRA controller.
  - It also serves control routes under `/_test/`. Each needs the random token that `start.sh` writes to `e2e/.generated/control.env`, so the tunnel does not expose them. Playwright fixtures use only these routes. Task 2 builds the router with `order/read` and `pref/set`; each later task registers the routes its specs need in `server.ts` (task 9: `order/create` (create and authorize a guest order); task 11: `op/capture`, `op/cancel`, `op/refund`; task 12: `profile/create`, `profile/delete`, `job/customerCleanup`, `customer/read`, `customer/deleteRemote`, and `order/create` takes a `customerNo`; task 13: `wallet/read`, `wallet/delete` (runs the same `customers.deletePaymentMethod` path as the `DeletePayment` append), `payment/createWithToken`, and `order/create` takes `saveCard` and `savedCardUUID`).
  - The harness `URLUtils` maps `Monei-Return` and `Monei-Notify` to the tunnel URLs.
  - Playwright drives MONEI's hosted page. It also drives a page that renders `pay.isml`'s data contract and loads the built `moneiPay.js`.
  - Needs `e2e/.env` with a `pk_test_` `MONEI_TEST_API_KEY` (optionally `MONEI_TEST_ACCOUNT_ID`). The user provides the file and the CI secrets.
- **Real SFCC locking, the SFRA wiring and the templates:** only in the SFRA e2e plan.
- **Commands:**
  - `pnpm install`, `pnpm lint`, `pnpm test`;
  - `pnpm build`: webpack to `cartridges/int_monei_sfra/cartridge/static/default/{js,css}`. The output is git-ignored and built before each release.
  - `pnpm e2e:start` (runs `pnpm build`, then the tunnel), `pnpm e2e`, `pnpm e2e:stop`.

## Progress Tracking

- Mark items `[x]` when done. New tasks get the ➕ prefix, blockers ⚠️.

## Solution Overview

### Cartridges

- **`int_monei`** is the core. It has no SFRA dependency, so a later Composable/SCAPI layer can reuse it. In `cartridge/scripts/monei/`:
  - `config`: site preferences, mode, keys per mode;
  - `version`: the version literal;
  - `api`: the REST client on `dw.svc`;
  - `signature`: v1/v2 verification;
  - `payload`: the create request from an order;
  - `checkout`: `authorize(order, instrument, request)` and `returnOutcome(order)`, the decision logic that the SFRA controllers and the harness share;
  - `notify`: the callback logic;
  - `sync`: the only code that changes payment state;
  - `operations`: capture, cancel, refund;
  - `customers`: the contract service;
  - `wallet`: saved cards;
  - `connect`: PKCE start and exchange, key swap;
  - `log`: the `monei` log category.

  Jobs: `jobs/reconcile.js`, `jobs/customerCleanup.js`.
- **`int_monei_sfra`:**
  - `hooks.json`: `app.payment.form.processor.monei`, `app.payment.processor.monei`, and `app.monei.order.placed`. The last one sends SFRA's confirmation email after `request.setLocale(order.customerLocaleID)`.
  - Controllers: `Monei` (`Pay`, `Return`, `Notify`), plus `server.prepend`/`append` (with the controller-local route name, for example `server.prepend('PlaceOrder')` in `CheckoutServices.js`) on `CheckoutServices-PlaceOrder`, `Checkout-Begin`, `PaymentInstruments-DeletePayment`, `-AddPayment`, `-SavePayment` and `RedirectURL-Start`.
  - ISML: payment option overrides (which also show the MONEI error), the payment summary, the pay page, the pending page, the neutral page.
  - Client JS: `moneiPay.js`.
- **`bm_monei`:**
  - `bm_extensions.xml`;
  - `MoneiSettings` (keys, mode, Connect, Apple Pay domain);
  - `MoneiOrders` (search, detail, capture, cancel, refund);
  - `MoneiConnect` (start, callback, disconnect).
- **No ports, factories or generic interfaces.** There is one implementation of each (the user's rule). The single custom hook, `app.monei.order.placed`, exists only so that `int_monei` (jobs included) never `require`s SFRA. `int_monei_sfra` is its one implementation.

### Flow

1. **Payment step.**
   - `processForm` (form-processor hook) reads `moneiMethod`, `moneiSavedCardUUID` and `moneiSaveCard` from `req.form`. It checks that the posted method matches SFRA’s selected method and passes its value and form field name to the base SubmitPayment completion handler. The cartridge uses SFRA’s `billing.xml`.
   - `Handle` puts one `OrderPaymentInstrument` of the chosen MONEI method on the basket. It stores:
     - `moneiSaveCard`: only for a registered buyer and the card method;
     - `moneiSavedCardUUID`: only if that UUID is a `MONEI_CARD` wallet entry with a `creditCardToken` of the current account and mode.
   - `Handle` refuses a MONEI method on a basket whose total is 0.
   - There is no MONEI call, and no amount or token comes from the client.
2. **Place Order.** `server.prepend('PlaceOrder', server.middleware.https, …)` in `controllers/CheckoutServices.js` (with `server.extend(module.superModule)`; SFRA route names are local to the controller) acts only when the basket's instrument is a MONEI method; otherwise it calls `next()`. It:
   1. refuses (403) a request without the `x-requested-with: XMLHttpRequest` header. Base checkout JS sends it; a cross-site form cannot;
   2. if the basket has more than one instrument, removes its MONEI instruments and returns a payment-stage error. It also refuses when `privacyCache` `fraudDetectionStatus` is set, as base does;
   3. runs the base validations: products, `app.validate.order`, shipping/billing presence, totals, `validatePayment`, `calculatePaymentTransaction`;
   4. runs `app.fraud.detection` with the basket. **A deliberate change from base**, which runs it after payment: here the MONEI payment is created in `Authorize`, and a saved card is charged at create, so a later `fail` would need a refund.
      - `fail`: set `fraudDetectionStatus` in `privacyCache` and answer the base fraud error. No order and no MONEI payment exist.
      - The result (`success` or `flag`) goes into `request.custom.moneiFraudStatus` for `Authorize`;
   5. `createOrder`, then `handlePayments` (calls `Authorize`);
   6. runs `app.post.auth` as base does. On a result whose `error` is truthy (a deviation from base, which answers any result that has an `error` key; a falsy `error`, such as `{error:false}`, lets the MONEI flow go on): cancel the MONEI payment when it is PENDING; when it is already SUCCEEDED or AUTHORIZED (a saved card), log at critical level ("post-auth refused a paid order, refund needed"); then set `moneiPostAuth` to `refused`, call `failOrder(order, true)` and answer the hook's result. If `handlePayments` already failed the order, set `moneiPostAuth` to `refused` and answer the hook's result when its `error` is truthy, or the payment-stage error otherwise. When the refusal hits an unbound order (create timeout) after a saved-card token was sent, it also logs at critical level ("may be charged, check MONEI");
   7. saves a registered buyer's shipping addresses and resets `usingMultiShipping`, as base does;
   8. sets `order.custom.moneiPostAuth` = `approved` and appends `{orderNo, orderToken}` to `session.privacy.moneiOrders` (a JSON string of the last 5, oldest dropped);
   9. answers JSON `{error:false, orderID, orderToken, continueUrl: Monei-Pay}`, ending with `this.emit('route:Complete', req, res)`.

   It never calls `placeOrder`.
3. **`Authorize` (`checkout.authorize`):**
   1. Build the request (`payload`), with `metadata` `{sfccOrderNo, sfccOrderToken}` and an `expireAt`.
   2. In its own transaction, before any MONEI call, write `order.custom.moneiOrderId` (the `orderId` to send), `moneiMode`, `moneiTransactionType`, `moneiFraudStatus` (from `request.custom`) and `moneiPostAuth` = `pending`. A callback that races the PlaceOrder request already sees a `flag`, and `sync` waits for the prepend to record `approved` (step 2.8) after `app.post.auth` before it places the order. A hook that throws counts as a refusal (step 2.6).
   3. Call `POST /payments`. Then:
      - **An id comes back with a status other than FAILED:** bind it (`paymentTransaction.transactionID`, and `moneiStatus` = the create status) and return `{error:false}`. The write re-reads the order first: when a callback already bound the same id, it keeps that binding and its newer `moneiStatus`; when another id is already bound (an earlier payment of this `orderId`), it keeps the existing binding, adds an order note with the new id, logs at critical level, and returns `{error:false}`. A commit conflict is re-read once and the same rules applied.
      - **The create answers FAILED (with or without an id; an id is kept in an order note), a 4xx, or the request cannot be sent** (currency without 2 decimals, invalid `orderId`, amount 0): return `{error:true}` and log the reason. Base `handlePayments` fails the order and reopens the basket. The prepend answers the payment-stage error.
      - **A 5xx or a timeout:** return `{error:false}`, with no binding. The MONEI payment may exist and may already have charged a saved card. The order stays CREATED, and the buyer gets the pending page. A signed callback binds it (`sync` binding rule).
4. **`Monei-Pay`.** POST from base checkout JS with `orderID` and `orderToken`, or GET with `orderID` only (reloads).
   1. The order must be in `session.privacy.moneiOrders`, and a posted token must equal the stored one. Otherwise 404.
   2. Open it with `getOrder(no, storedToken)` and fetch the payment:
      - unbound order: pending page;
      - onsite method and `nextAction.type` `CONFIRM`: render `pay.isml` with the monei.js v3 component and `paymentId`;
      - another `nextAction.redirectUrl`: 302 to it (hosted page, 3DS);
      - no `nextAction`: 302 to `Monei-Return`.
   3. Components:
      - `CardInput` plus a cardholder name field, then `confirmPayment({paymentId, paymentToken, paymentMethod:{card:{cardholderName}}})`;
      - `Bizum`, `PayPal` (with the transaction type stored at create, since the MONEI payment response omits it) and `PaymentRequest`, each with `paymentId`;
      - no element id `monei-paypal`.
   4. Component validation errors stay on the page. After `confirmPayment` resolves or rejects, go to `Monei-Return`.
5. **`Monei-Return`.** `completeUrl` = `failUrl` = `cancelUrl` = `Monei-Return?orderID=<no>`; no token appears in any URL. It runs in the buyer's session.
   1. The order must be in `session.privacy.moneiOrders`; it is opened with the stored token. Otherwise (a different browser, or a session older than 30 min), render `monei/neutral.isml`: "we are processing your order", with no order data.
   2. `checkout.returnOutcome(order)`:
      - **MONEI PENDING with `nextAction.type` `CONFIRM`** (the buyer cancelled or left the hosted page, or the onsite confirm failed before the processor): cancel the payment at MONEI. Accepted or not (400, 5xx, timeout), fetch the payment again and go on as below with that status. A payment still PENDING gives `pending`.
      - **Then** `sync(order, {payment, reopenBasket:true})`. The outcome follows the order: `placed`, `failed` (FAILED) or `pending`.
      - **On `ConflictError`** (usually the callback's status-only write committed first), run that `sync` once more on the fresh order. A second conflict gives `pending`.
   3. By outcome:
      - **placed:** an auto-POST form to `Order-Confirm` with `orderID` and `orderToken`;
      - **failed:** `sync` returns `{basketReopened}` from the `failOrder(order, true)` result (its `Status` details carry the `basket`); an order already FAILED (by reconcile) skips `failOrder` and has no reopened basket. With a reopened basket: store the message key in `session.privacy.moneiError` and redirect to `Checkout-Begin?stage=payment`; the `Checkout-Begin` append moves it into the view data once, and the payment options template shows it. Without one (`Checkout-Begin` would redirect to an empty cart): render `monei/failed.isml` ("the payment did not complete; your cart could not be restored") and leave any other basket of the buyer untouched;
      - **pending:** render `monei/pending.isml` (the order number, and "we will email you when the payment completes").
6. **`Monei-Notify`** (POST, public): `notify.handle(rawBody, header)`.
   1. Parse the body for `id`, `orderId` and, when present, `livemode`. A body with no string `id`: 400.
   2. **Verified path.** When `livemode` is present and that mode's key is set, verify with that mode's credentials: an `mk_` key verifies any `v2` with the signing secret, a `pk_` key verifies `v1` with the API key. On success:
      - fetch the payment `id` with that mode's key; its `livemode` must equal the chosen mode, otherwise 200 with a critical log;
      - open the order with `getOrder(metadata.sfccOrderNo, metadata.sfccOrderToken)`, then `sync(order, {payment})`.
   3. **Fallback path** (no valid signature: forged; a revoked creating key, which gives `v1` only or no header; or a failed secret read). MONEI computes the headers once per callback and every retry repeats them, so asking MONEI to retry never helps. Instead:
      - the body's `orderId` must start with the current `moneiOrderIdPrefix`; strip it and open the order with `getOrder(no)`. "Limit Storefront Order Access" allows this only for CREATED orders, which are exactly the ones reconcile cannot settle when unbound. For any other order `getOrder(no)` throws `SecurityException` (or logs, when the preference is off): catch it and treat it as "not CREATED";
      - no prefix match, not found, not CREATED, or no `custom.moneiOrderId` (not a MONEI order, or `Authorize` not committed yet): 200, warning log, no MONEI call. Reconcile covers placed AUTHORIZED and CREATED bound orders; an unbound order's charge is logged at critical level by reconcile at 60 min;
      - CREATED: fetch the body's `id` with the key of `order.custom.moneiMode` (that key empty: 200, critical log), then `sync(order, {payment, untrusted:true})`. Nothing from the body is trusted: `sync`'s binding check (`orderId` equals `moneiOrderId`) and amount check stop a forged or foreign id. On this path a fetch 404, and a payment of another order, log a warning, not critical (anyone can post an `id`).
   `notify.handle` returns `{status, path}` (`verified` or `fallback`) so tests can tell the paths apart.
   4. Answers:
      - **200:** processed; no such order; a fallback with nothing to do; or a fetch 401/403/404 (on the verified path a critical log: the payment's key or account is gone; on the fallback path a warning).
      - **503:** a fetch 409, 429, 5xx or timeout, a commit conflict, or a placeable CREATED order awaiting post-auth approval.
7. **`reconcile` job** (every 15 min, site-scoped).
   - It runs `OrderMgr.processOrders(fn, query)`, the batch API for jobs, which calls the function once per matching order with no 1000-order cap (`searchOrders` caps at 1000). The search index lags by seconds, which the 2-min minimum age absorbs.
   - It selects orders created within the last 35 days, with `custom.moneiOrderId` set and `custom.moneiPlaceError` empty, and one of these states:
     - **CREATED and older than 2 min:** `sync`. After that:
       - an order with `moneiStatus` FAILED, CANCELED, EXPIRED or REFUNDED and older than 30 min (the buyer never returned) is failed with `failOrder(order, false)`;
       - an unbound order older than 60 min is failed. When a saved-card token was sent, it also logs at critical level: "may be charged, check MONEI".
     - **placed with `custom.moneiStatus` AUTHORIZED:** `sync`. The 35-day window gives reconcile time to record a capture or expiry after the nominal hold duration, even when authorization occurred after order creation.
   - A MONEI error on one order is logged, and the job goes on.
8. **BM panel and operations:** see Technical Details. BM and `operations` call `sync` only for orders that are not CREATED. The BM cartridge path has no `int_monei_sfra`, so BM never places an order or sends an email.

### `sync(order, opts)`

- **Input:** `opts.payment` when Notify already fetched it. Otherwise `sync` fetches the bound payment (`paymentTransaction.transactionID`) with the key of `order.custom.moneiMode`.
- **Binding:**
  - A bound order accepts only its own payment id. Any other id gives a critical log and no change. With `opts.untrusted` (the Notify fallback) a payment whose `orderId` is not this order's logs only a warning, since anyone can post such an id; a second payment of this order stays critical.
  - An unbound order accepts a payment whose `orderId` equals `order.custom.moneiOrderId`, and binds it in the same transaction.
- **Checks before any change:**
  - the payment's `livemode` must match `order.custom.moneiMode` (critical log and no change otherwise);
  - `moneiPostAuth` is `pending` or `refused`: placement is blocked. Notify answers 503 only when a valid, placeable payment belongs to a CREATED order whose gate is pending and which has no placement error. Reconcile sets `moneiPlaceError` = `POST_AUTH_UNKNOWN` and logs at critical level if a CREATED order with a pending gate is older than 10 min and its payment is SUCCEEDED, AUTHORIZED, PARTIALLY_REFUNDED or REFUNDED;
  - `moneiPlaceError` is set: no placing, on every path (Return, Notify, reconcile, BM); the status is still recorded;
  - `moneiStatus` moves only forward. Rank: PENDING < AUTHORIZED < SUCCEEDED < PARTIALLY_REFUNDED < REFUNDED; FAILED, CANCELED and EXPIRED may follow only PENDING or AUTHORIZED. A fetched status that would move it backward (a stale snapshot read after a newer commit) is a no-op;
  - the payment's `amount` and `currency` must equal the order's minor-unit total and currency. A mismatch gives a critical log and no change (always critical: the binding check already proved the payment is this order's).
- **Decide, then write:**
  - The decision is made from the fetched payment and the order as read. The writes go in one `Transaction.wrap`.
  - A commit conflict means another writer changed the order first. `sync` throws `ConflictError` without retrying:
    - Notify answers 503;
    - Return runs `sync` once more on the fresh order (Flow step 5), so a buyer whose callback won still gets the failed outcome and a reopened basket;
    - reconcile tries again on its next run.
- **Effects after the commit that placed the order:**
  - **Email, at most once:** the placing transaction itself sets `order.custom.moneiEmailClaimed`, so the writer that commits the placement owns the email; after that commit it calls `app.monei.order.placed`. A throw logs at critical level ("confirmation email not sent"), with no retry. A losing writer never places and never sends.
  - **Wallet, idempotent:** `wallet.saveFromPayment` (task 13) checks for an existing entry with the token and creates it in one transaction; a conflict re-reads once. A later sync of a placed order calls it again when `moneiSaveCard` is set and no entry exists.
  - Effects run only where `app.monei.order.placed` is registered (`HookMgr.hasHook`), so a BM sync sends no email.

| MONEI status | Order CREATED | Order FAILED | Order placed (NEW / OPEN / COMPLETED) | Order CANCELLED |
| --- | --- | --- | --- | --- |
| SUCCEEDED | place, PAID | `moneiStatus` set; critical log (money taken for a failed order) | set PAID if it is not already | `moneiStatus` set; critical log (money taken for a cancelled order) |
| AUTHORIZED | place, NOT_PAID | `moneiStatus` set; critical log (open hold) | no-op | `moneiStatus` set; critical log (open hold) |
| PENDING (and `PENDING_PROCESSING`) | no-op | no-op | no-op | no-op |
| FAILED, CANCELED, EXPIRED | `moneiStatus` set; with `opts.reopenBasket`: `failOrder(order, true)` | no-op | `moneiStatus` set and an order note; critical log if it was AUTHORIZED, except when the Business Manager operation released it | `moneiStatus` set |
| PARTIALLY_REFUNDED | place, PAID; note; critical log (the success callback was lost) | `moneiStatus` set; critical log | `moneiStatus` set, an order note, and PAID | `moneiStatus` set and an order note |
| REFUNDED | `moneiStatus` set; with `opts.reopenBasket`: `failOrder(order, true)`; critical log | `moneiStatus` set | `moneiStatus` set, an order note, and PAID | `moneiStatus` set and an order note |
| anything else (PAID_OUT) | no-op, warning | no-op, warning | no-op, warning | no-op, warning |

- **"Place":**
  1. `OrderMgr.placeOrder` must return an OK `Status`.
  2. Set the confirmation status CONFIRMED, or NOT_CONFIRMED when `moneiFraudStatus` is `flag`.
  3. Set the export status READY, and the payment status from the table.

  When `placeOrder` fails:
  - write `moneiPlaceError` (the status code) and `moneiStatus`;
  - log at critical level: "money taken, order not placed: <code>";
  - do nothing else. Reconcile skips orders with `moneiPlaceError`.
- **Failing a CREATED order:** only `Monei-Return` (in the buyer's session, with `reopenBasket`) and the reconcile job (after 30 min) do this. A callback only records `moneiStatus`. So a buyer whose callback arrived first still gets a reopened basket on return.
- **No revival.** A paid payment for a FAILED order is only logged at critical level, and the merchant refunds it or re-creates the order. Revival (`undoFailOrder`) was dropped:
  - it can fail on inventory or coupons, and roll back its transaction;
  - it could create a second paid order.

  With the rules above, a paid payment reaches a FAILED order in two cases: an unbound order's payment arrives more than 60 min late, or `app.post.auth` refuses a saved-card payment MONEI already charged.
- **Every applied status** writes `order.custom.moneiStatus`. A change adds the order note `MONEI <status> <payment id>`.

### Key decisions

- **Payment methods:** one payment processor `MONEI` and six payment methods, which the merchant enables one by one in BM: `MONEI_CARD`, `MONEI_BIZUM`, `MONEI_PAYPAL`, `MONEI_WALLET` (Apple Pay / Google Pay), `MONEI_MBWAY`, `MONEI_MULTIBANCO`.
  - Hosted or onsite: `moneiOnsiteMethods` (card, Bizum, PayPal and wallet only).
  - AUTH or SALE: `moneiTransactionType`. Bizum, MB WAY and Multibanco are always SALE.
- **`orderId`:** `moneiOrderIdPrefix` (at most 20 of `[A-Za-z0-9_-]`) plus the order number, stored in `order.custom.moneiOrderId`.
  - A failed order means the buyer's retry is a new SFCC order with a new number. MONEI's duplicate check therefore guards against double charges, and Multibanco or MB WAY never block a later method.
  - A value that breaks MONEI's rule `^[a-zA-Z0-9_@./#&+-]{1,40}$` fails `Authorize` before any MONEI call.
  - Stores or staging copies on one MONEI account must set different prefixes (README).
- **`expireAt`:** now + 60 min for card, Bizum, PayPal and the wallet. MB WAY and Multibanco keep MONEI's default: the buyer pays them later by design. Reconcile fails the CREATED order of an expired payment.
- **Amounts:**
  - 2-decimal currencies only.
  - Minor units = `Math.round(order.totalGrossPrice.value * 100)`, after checking `Currency.getCurrency(code).getDefaultFractionDigits() === 2`.
  - The amount must be above 0.
- **Mode per order:** `order.custom.moneiMode` is written at `Authorize`. `sync`, operations and the job use that mode's key, so a mode switch never breaks open orders. Wallet entries store `moneiMode`, `moneiAccountId` and `moneiCustomerId`.
- **Credential source by key prefix:** `pk_` = manual, `mk_` = Connect. There is no separate preference.
- **Logging:** category `monei` (`Logger.getLogger('monei', 'monei')`). Critical cases use `fatal`, errors use `error`. Service log callbacks return only `<METHOD> <path> <status> <requestId>`.
- **User-Agent:** `MONEI/Salesforce/<version> (compat <major>.<minor>)`, formatted from `System.compatibilityMode` (2207 gives `22.7`). `<version>` is the literal in `scripts/monei/version.js`. The drift gate checks that it equals `package.json`.
- **Connect switch:** `config.CONNECT_ENABLED`, a constant that stays false until the broker client is live (task 16). It changes in a release; it is not a merchant setting.
- **An order cancel in BM does not void a hold.** SFCC has no hook for it. The README tells the merchant to press Cancel in the MONEI panel; otherwise the card hold expires after 7 days. `operations.capture` refuses a CANCELLED order.

### Known gaps

- **No SFCC run yet.** Until the SFRA e2e plan runs, these run only in unit tests with stubs: the `int_monei_sfra` and `bm_monei` controllers, the ISML, the PlaceOrder prepend, and real `Transaction` behaviour. The README says "beta, not run on SFCC".
- **A paid payment for a FAILED order** (an unbound order whose payment arrives more than 60 min late, or a post-auth refusal of a charged saved card) is logged at critical level by reconcile or the prepend; a later unverifiable callback for it only logs a warning. The merchant refunds it or re-creates the order.
- **Session timeout:** the buyer's session expires 30 min after the last request. A buyer who returns later gets the neutral page, with no message and no reopened basket. Reconcile still settles the order.
- **MONEI dashboard actions:** a refund, capture or void made in the MONEI dashboard reaches SFCC only through the reconcile job (CREATED or AUTHORIZED orders), or when the BM panel opens the order (it syncs on view).
- **A PlaceOrder request that dies after `Authorize`** (instance crash, timeout) leaves `moneiPostAuth` `pending`: a charged payment gets `moneiPlaceError` `POST_AUTH_UNKNOWN` and a critical log, and the merchant decides.
- **The confirmation email is sent at most once:** a failed send is logged at critical level and not retried.
- **Two same-amount refunds within 3 s by two operators:** MONEI deduplicates them, and both operators can see success (both read the same starting `refundedAmount`); concurrent refunds of different amounts can make a successful refund fail the delta check. The outcome under concurrency is ambiguous: the BM view syncs and shows MONEI's real refunded amount. Only one refund is made, while the order notes show two.
- **"Filter Storefront Orders by Customer Session"** makes `getOrder(no)` return null even for CREATED orders, so the Notify fallback never finds an order. Unverifiable callbacks of unbound orders are then lost, and reconcile fails those orders at 60 min with its critical log (README).
- **Changing `moneiOrderIdPrefix`** while unbound CREATED orders exist: their unverifiable callbacks no longer match the prefix, and reconcile fails them at 60 min (critical log when a saved card was sent). Change the prefix only with no open orders (README).
- **`app.post.auth` refusing a saved-card payment that MONEI already charged** fails the order and logs at critical level: the merchant refunds it.
- **Not supported:** partial capture, a zero-amount "add card", a Composable/SCAPI layer, SFRA below 7.
- **Customer delete:** a deleted customer reaches MONEI within a day (the cleanup job), not at once. The OCAPI delete hook was dropped: it may run with no site, so it could not read the site's keys.
- **Hostile `Monei-Return` link:** a top-level link to `Monei-Return?orderID=<n>`, opened by a buyer whose session holds order `<n>` while still on its onsite pay page, cancels that payment. The buyer gets a reopened basket and pays again. This is griefing only, with no money impact.
- **Byte-exact callback bodies:** whether `request.httpParameterMap.requestBodyAsString` keeps a non-ASCII UTF-8 body byte-exact for the HMAC is UNCONFIRMED. The SFRA e2e plan tests it.
- **Email locale from jobs:** the reconcile job sends the confirmation email after `request.setLocale(order.customerLocaleID)`. Whether templates follow that locale in a job is UNCONFIRMED (SFRA e2e plan).

## Technical Details

### Metadata (`metadata/`, site import layout)

The site id placeholder is `RefArch`. The README tells merchants to rename `sites/RefArch` and the `jobs.xml` `site-id` to their own site id.

- `sites/RefArch/payment-processors.xml`: `MONEI`.
- `sites/RefArch/payment-methods.xml`: the six methods, disabled by default.
- `services.xml`:
  - `monei.http`: HTTP, 30 s timeout profile, credential `monei.http.credential` with URL `https://api.monei.com/v1/`;
  - `monei.oauth`: HTTP form, 40 s timeout profile, credential `monei.oauth.credential` with URL `https://oauth.monei.com/`. Dev changes the credential URL in BM.
- `meta/system-objecttype-extensions.xml`:
  - **SitePreferences**, group `MONEI`:
    - `moneiMode` (enum `test`/`live`);
    - `moneiTestAccountId`, `moneiLiveAccountId` (string);
    - `moneiTestApiKey`, `moneiLiveApiKey`, `moneiTestSigningSecret`, `moneiLiveSigningSecret` (password);
    - `moneiTransactionType` (enum `SALE`/`AUTH`), `moneiOnsiteMethods` (set-of-string), `moneiOrderIdPrefix` (string).
  - **Order:** `moneiOrderId`, `moneiMode`, `moneiStatus`, `moneiTransactionType`, `moneiFraudStatus`, `moneiPostAuth`, `moneiPlaceError` (strings), `moneiEmailClaimed` (boolean).
  - **OrderPaymentInstrument** (basket instruments too): `moneiSaveCard` (boolean), `moneiSavedCardUUID` (string).
  - **CustomerPaymentInstrument:** `moneiMode`, `moneiAccountId`, `moneiCustomerId` (strings). The token and card data use the system fields.
- `meta/custom-objecttype-definitions.xml`:
  - `MoneiCustomer`, site scope: key `key` = `<customerNo>_<accountId>_<mode>`, plus `customerNo`, `accountId`, `mode`, `moneiCustomerId`.
  - `MoneiConnectState`, site scope, `retention-days` 1: key `state`, plus `verifier` (password) and `redirectUri` (string). Its age comes from the system `creationDate`.
- `jobs.xml` (`ExecuteScriptModule` steps, `<context site-id="RefArch">`): `MONEI-Reconcile` every 15 min and `MONEI-CustomerCleanup` daily. Task 10 creates the file and task 12 extends it.

### Payment request (`payload.build(order, request)`)

- `amount`, `currency`, `orderId`, `expireAt` (see Key decisions).
- `description` = `<site name> - #<order number>`.
- `completeUrl` = `failUrl` = `cancelUrl` = `Monei-Return?orderID=<no>`, with no token.
- `callbackUrl` = `Monei-Notify`. All URLs are https and absolute.
- `allowedPaymentMethods`:

  | Method | Value |
  | --- | --- |
  | card | `["card"]` |
  | Bizum | `["bizum"]` |
  | PayPal | `["paypal"]` |
  | wallet | `["applePay","googlePay"]` |
  | MB WAY | `["mbway"]` |
  | Multibanco | `["multibanco"]` |

- `transactionType`.
- `metadata` `{sfccOrderNo, sfccOrderToken}`.
- `customer` (email, name, phone); `billingDetails` and `shippingDetails` from the order addresses.
- `sessionDetails`: `ip` = `request.httpRemoteAddress`, `userAgent` = `request.httpUserAgent`, `lang` = the locale's language.
- For a logged-in buyer only:
  - `customerId` from the saved wallet card, or from the customers service otherwise (fail-open; task 12);
  - `generatePaymentToken: true` when `moneiSaveCard` is set;
  - or `paymentToken` = the wallet card's `creditCardToken`, when paying with a saved card.
- An empty value is left out, never sent.

### Operations (`int_monei/operations`)

- **Each operation:**
  1. applies the order-state refusals below first (no MONEI call); then fetches the payment with the order's mode key, and decides on MONEI's state;
  2. calls MONEI;
  3. runs `sync` for orders beyond CREATED and logs local sync failures;
  4. adds an order note with the operator (`session.userName` in BM, or the job name), the amount, and the MONEI result. It retries the note once after a failed write and logs a second failure at critical level;
  5. returns `{ok, messageKey}`. A confirmed MONEI success retains its success notice even if local sync or audit writes fail.

  MONEI 400 `Request is in progress, please try again later` and any 409 map to `operation.retry`.
- **`capture(order)`:**
  - CREATED, CANCELLED, or FAILED order: refused.
  - AUTHORIZED: `POST /payments/{id}/capture` with no amount. The answer must say SUCCEEDED; otherwise refused.
  - SUCCEEDED: no call, ok (captured in the dashboard).
  - Anything else: refused.
- **`cancel(order)`:**
  - CREATED order: refused. Return and the job handle a PENDING payment; the hold of an AUTHORIZED `moneiPlaceError` order must be released in the MONEI dashboard (or it expires after 7 days).
  - AUTHORIZED: `POST /payments/{id}/cancel`.
  - CANCELED, EXPIRED or FAILED: no call, ok.
  - Anything else: refused.
- **`refund(order, amountMinor)`:** allowed on a CREATED order too, so the merchant can return the money of a `moneiPlaceError` order (no `sync` then).
  - SUCCEEDED or PARTIALLY_REFUNDED, and `0 < amount <= payment.amount - refunded`, where `refunded` = `payment.refundedAmount` or 0 when the field is absent (it is optional in the OpenAPI): `POST /payments/{id}/refund` with an explicit `amount`. Refused when the answer's `refundedAmount` did not grow by `amount` (MONEI's 3 s idempotency).
  - REFUNDED: refused ("already refunded").
  - Anything else: refused.
- **BM panel (`MoneiOrders`):**
  - Search by order number.
  - The detail view syncs when the order is not CREATED. It then shows the status, amount, refunded amount (from the fetched payment), method, mode and actions.
  - Actions are POST with `CSRFProtection.validateRequest()`.

### Credentials and Connect (`bm_monei`)

- **Settings page (`MoneiSettings`):**
  - Fields:
    - mode;
    - per mode: read-only account ID and manual key entry (`pk_test_` / `pk_live_` only; the mode must match the key prefix);
    - a connected mode keeps its broker-issued account id unless a manual key replaces that mode's credentials;
    - transaction type, onsite set, `orderId` prefix.
  - Every POST is checked with `CSRFProtection.validateRequest()`.
  - **Key probe on save:** the selected mode requires a stored or submitted key. Use `GET /allowed-payment-methods` to verify a new manual key or recover a missing account ID for the selected mode.
    - A successful response must supply a nonempty account ID and the expected mode. Save the verified account ID and clear any signing secret when replacing a key.
    - A 400 or a successful response without valid account details cannot verify the account.
    - A 401 or 403 rejects the key. Other failures report that MONEI is unreachable. Refusals leave preferences unchanged.
  - **Apple Pay:** after a save with the wallet method enabled, `POST /apple-pay/domains` for `Site.current.httpsHostName`. A refusal is a warning, and the save stands. Other domains are covered in the README.
- **Connect.** Shown only when `config.CONNECT_ENABLED` is true.
  - **Start** (POST, CSRF, BM role):
    1. Generate an S256 PKCE verifier of 64 characters (48 random bytes, base64url) and a `state` of 32 random bytes (base64url, 43 characters).
    2. Store a `MoneiConnectState` row with the verifier and exact callback URL.
    3. 302 to `<monei.oauth URL>integrations/authorize?client_id=salesforce&redirect_uri=<BM callback>&state&code_challenge&code_challenge_method=S256`.
  - **Callback** (`MoneiConnect-Callback`, a BM route, so it requires the admin session):
    1. `state` must match `^[A-Za-z0-9_-]{43}$`.
    2. Delete the row first. Go on only if it existed in the current site and is younger than 20 min.
    3. Exchange through `monei.oauth`: `POST integrations/token`, a form body with `code`, `code_verifier`, `client_id` and `redirect_uri`. The `redirect_uri` is rebuilt with `URLUtils` and must equal the start value.
    4. Its log callbacks follow the `api` rule: no `code`, verifier, key or secret.
  - **For each mode returned:**
    - The key prefix must match the mode: `mk_test_` for test, `mk_live_` for live.
    - An empty `signingSecret` is `keyRejected`.
    - Probe the key. A 2xx or 400 proves a broker-issued key. Only proven values replace the old ones (key, secret, account id).
    - Show the broker `errors` codes: `blocked`, `ineligible`, `cap`, `not_approved`, `temporarily_unavailable`.
    - Register the Apple Pay domain again after a swap.
  - **Disconnect** (POST, CSRF):
    - Clear each mode whose key starts with `mk_`. Manual `pk_` values stay untouched.
    - The key stays active at MONEI until it is revoked in the dashboard (README).

### Customers (contract v10) and saved cards

- **Service `customers` (`int_monei/customers`).** The rules follow contract v10 with the saved-card ownership and retry behavior below.
  - Functions:
    - `getOrCreateCustomerId(profile, order)`;
    - `forgetCustomerId(customerNo, staleId)`;
    - `deletePaymentMethod(entry)`, which uses the entry's mode, account, customer ID and token. Checkout offers only entries that carry a customer ID;
    - `deleteCustomer(customerNo)`.
  - **Mapping:** Site-scoped `MoneiCustomer` rows. The create and its commit sit in one `Transaction.wrap`. Any exception there, a duplicate key included, means "another request may have won": read the row again with `CustomObjectMgr.getCustomObject`.
  - **Re-check after the save:** `CustomerMgr.getCustomerByCustomerNumber` still finds the profile.
  - **Stale customer:** a create-payment 404 whose message is exactly `Customer not found` triggers `forgetCustomerId`, then one retry without `customerId`. The retry also drops `generatePaymentToken`, because a token needs an owner. If the rejected ID came from the saved card, clear the selected wallet UUID and retry without the token because deleting its owner invalidates the token.
  - Errors are logged with the prefix `[MONEI Customers]`. A payment never fails because of customer code.
- **Delete trigger:** the `MONEI-CustomerCleanup` job (daily, site-scoped).
  - For each `MoneiCustomer` row whose profile is gone, it runs `deleteCustomer` for that customer number. It uses the row's mode key and the contract's step-1 match: that mode's account id equals the row's, and the key is not empty.
  - Rows whose profile exists are never touched.
  - Contract step 0 (subscriptions) does not apply.
- **Wallet (`int_monei/wallet`):**
  - **`saveFromPayment(order, payment)`.** It runs after the commit, for a registered customer whose order instrument has `moneiSaveCard`. When the payment carries a customer ID and no wallet entry has `creditCardToken` = `payment.paymentToken`, it creates a `CustomerPaymentInstrument` `MONEI_CARD` with:
    - `creditCardType` from the brand;
    - `creditCardNumber`, masked from last4;
    - `creditCardExpirationMonth`/`Year`, from `card.expiration` (epoch seconds, UTC);
    - `creditCardToken`;
    - `moneiMode` from the order, plus `moneiAccountId` and `moneiCustomerId` from the MONEI payment.
  - **`listForCheckout(customer)`:** the `MONEI_CARD` entries of the current mode and account.
  - Sites sharing a customer list can use and revoke a card under its stored owner when the site's credentials match its account and mode.
- **SFRA wallet changes:**
  - `server.append('Begin')` in `controllers/Checkout.js` adds `moneiSavedCards` from `listForCheckout` (task 13).
  - `server.append('DeletePayment')` in `controllers/PaymentInstruments.js`: when the instrument being removed is `MONEI_CARD`, call `customers.deletePaymentMethod(entry)` for the signed-in shopper. It is fail-open: the wallet entry is removed either way.
  - `server.prepend('AddPayment')` and `server.prepend('SavePayment')` in the same controller: 404 when `CREDIT_CARD` is inactive and `MONEI_CARD` is active; otherwise `next()`.
- **Contract v10** (the shared file; v9 went to Sylius, so Saleor, commercetools and Salesforce share v10, approved 2026-12-01 and owned by the integration plugins plan thread):
  - "SDK rules" is scoped to the PHP plugins.
  - `metadata.platform` adds `salesforce`.
  - A new Salesforce column:
    - mapping: a custom object;
    - delete trigger: a daily job;
    - no subscriptions (test 13 does not apply);
    - add card: not offered;
    - the stale-customer retry also drops `generatePaymentToken`.
  - No rule changes for the PHP plugins.

## What Goes Where

- **Implementation Steps:** code, unit tests, harness e2e and CI in this repo. Two cross-repo tasks each need the user's OK before any push: task 16 (the broker client) and task 17 (contract v10 copy).
- **SFRA storefront e2e:** `docs/plans/20261130-salesforce-monei-v2-sfra-e2e.md`.
- **Post-Completion:** release, docs, the Medusa issue and AppExchange. These need the user's OK or other systems.

## Implementation Steps

### Task 1: Repo reset, tooling, in-memory `dw` and unit test infrastructure

**Files:**
- Delete:
  - 1.x cartridges: `cartridges/int_monei_sfra/**`, `cartridges/bm_monei/**`;
  - other 1.x files: `metadata_monei.zip`, `documentation/`, `webpack.config.js`, `jsconfig.json`;
  - old lint config: `.eslintrc.json`, `.eslintignore`, `.stylelintrc.json`.
- Create:
  - root: `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml` (`minimumReleaseAge: 1440`, as in `authorization-service`), `.nvmrc`, `eslint.config.js`, `webpack.config.js`, `vitest.config.ts`, `CONTRIBUTING.md`, `.github/workflows/ci.yml`;
  - tests: `test/resolver.ts`, `test/dw/**`, `test/stubs/**`, `test/unit/tooling.test.ts`, `test/unit/dw.test.ts`;
  - cartridges: `cartridges/{int_monei,int_monei_sfra,bm_monei}/cartridge/<name>.properties`, `cartridges/*/package.json`, `cartridges/*/.project`, and `cartridges/int_monei/cartridge/scripts/monei/version.js` (`2.0.0-beta.1`).
- Modify: `.gitignore` (the built `static/default/{js,css}`), `README.md` (a stub that points to this plan until task 20).

- [x] Delete every 1.x file listed above.
- [x] `package.json`:
  - pnpm, with Node from `.nvmrc` (current LTS);
  - dev dependencies: Vitest, ESLint 9 + `eslint-plugin-es-x` (the 22.7 feature set on server paths), webpack 5 + sass, Playwright. No `dw-api-mock`;
  - scripts: `lint`, `test`, `build`, `e2e:start`, `e2e`, `e2e:stop`;
  - webpack: one entry per file in `cartridges/int_monei_sfra/cartridge/client/default/{js,scss}`, output to `static/default/{js,css}`. It passes with no entries.
- [x] `test/dw/`: the in-memory `dw` (Testing Strategy).
- [x] `test/resolver.ts` (per-cartridge path, Testing Strategy) and `test/stubs/server.js`. The stub supports `get`, `post`, `prepend`, `append`, `extend`, `exports`, `middleware.https`, `route:BeforeComplete` and `route:Complete`. `prepend`/`append` on a route name the extended controller stub does not declare throws, so a wrong route name fails a unit test. It runs a route's middleware chain with a fake `req` and `res` (`setViewData`, `json`, `redirect`, `render`, `setStatusCode`).
- [x] CI `ci.yml`: install, lint, `pnpm test` and `pnpm build`, on PRs and on `main`. Actions are pinned to a SHA. One aggregate `CI` job.
- [x] Tests:
  - `tooling.test.ts`: a server-path fixture with a construct that compatibility mode 22.7 does not support (from the SFCC page, for example `async function`) fails ESLint, and the same file with a supported construct (an arrow function) passes. Bug caught: server code that SFCC cannot run passes lint, or valid code is refused.
  - `dw.test.ts`: `Mac` HMAC-SHA256 of `"a"` with key `"k"` equals the literal hex from Python. Bug caught: a no-op crypto mock makes every signature test in task 5 pass vacuously.
- [x] `pnpm lint`, `pnpm test` and `pnpm build` pass.

### Task 2: Harness e2e infrastructure

**Files:**
- Create:
  - harness: `test/harness/svc.ts` (the real `dw/svc` over a sync HTTP worker), `test/harness/loader.ts` (reuses `test/resolver.ts` and overrides only `dw/svc` and `URLUtils`), `test/harness/server.ts`;
  - e2e: `e2e/playwright.config.ts`, `e2e/scripts/start.sh`, `e2e/scripts/stop.sh`, `e2e/scripts/tunnel.sh`, `e2e/utils/preflight.ts`, `e2e/.env.example`, `e2e/specs/smoke.spec.ts`, `e2e/README.md`.
- Modify: `.gitignore` (`e2e/.env`, `e2e/.generated/`), `package.json` (scripts).

- [x] `svc.ts`:
  - `LocalServiceRegistry.createService(id, callbacks)` returns a service whose `call()` runs `createRequest`, makes the HTTPS request synchronously (a worker thread plus `Atomics.wait`), then runs `parseResponse`.
  - The result mirrors `dw.svc.Result`: `ok`, `status`, `error`, `errorMessage`, `object`.
  - Base URLs and timeouts mirror `services.xml`.
- [x] `server.ts`: an HTTP server on a local port that holds the in-memory `dw` state, with `POST /notify` and `GET /return` (both answer 200 until tasks 9 and 10 fill them in, so MONEI does not keep retrying) and the token-protected `/_test/` router with `order/read` and `pref/set` (Testing Strategy). A request to `/_test/` without the token gets 404.
  - `tunnel.sh` opens a cloudflared quick tunnel and writes the public URL to `e2e/.generated/tunnel.env` (Medusa's pattern).
  - The harness `URLUtils` maps `Monei-Return` and `Monei-Notify` to `<tunnel>/return` and `<tunnel>/notify`.
  - `start.sh` runs `pnpm build` first.
- [x] `preflight.ts`:
  - refuses a key that does not start with `pk_test_` (the harness verifies v1; an `mk_` key would also need its secret);
  - checks with `GET /allowed-payment-methods` that the account offers card, Bizum and PayPal;
  - never puts the key in an error message.
- [x] ⚠️ The spec below needs `e2e/.env`, which the user provides. If the file is missing, leave this checkbox and the harness specs of later tasks unchecked with a ⚠️ note, and go on. Unit tests do not need it.
- [x] `smoke.spec.ts`: a raw `GET /allowed-payment-methods` through the harness service answers 200. Bug caught: the sync HTTP bridge or the TLS path is broken, so no later spec can run.
- [x] `pnpm test` passes. When `e2e/.env` exists, `pnpm e2e:start && pnpm e2e` also passes.

### Task 3: Base metadata and the drift gate

**Files:**
- Create: `metadata/sites/RefArch/payment-processors.xml`, `metadata/sites/RefArch/payment-methods.xml`, `metadata/services.xml`, `metadata/meta/system-objecttype-extensions.xml`, `metadata/meta/custom-objecttype-definitions.xml`, `metadata/README.md` (import order, site-id rename), `test/unit/metadata.test.ts`

- [x] Write the XML as in Technical Details > Metadata, without `jobs.xml`. Tasks 10 and 12 add it.
- [x] Drift gate `metadata.test.ts`. It scans `cartridges/` and checks:
  - each `getCustomPreferenceValue('<id>')` id is declared on SitePreferences;
  - each `.custom.<attr>` id is declared on some system or custom object type in the metadata;
  - each `CustomObjectMgr` type is declared;
  - each `LocalServiceRegistry.createService('<id>')` exists in `services.xml`;
  - each `Resource.msg(key, bundle)` key exists, for the repo's own bundles (`monei`, `monei_bm`) only;
  - when present, each `hooks.json` script path and each `jobs.xml` script module exists;
  - each cartridge with a `hooks.json` has `"hooks"` in its `package.json`;
  - `version.js` equals the `package.json` version.
  - Bugs caught: a preference, attribute, object type or service used but never imported (SFCC returns null and the cartridge silently misbehaves); hooks that never load; a job that points to a renamed script; a missing message; a stale User-Agent version.
- [x] `pnpm test` passes.

### Task 4: Configuration, logging and the MONEI API client

**Files:**
- Create: `cartridges/int_monei/cartridge/scripts/monei/config.js`, `log.js`, `api.js`, `test/unit/int_monei/api.test.ts`

- [x] `config`: `mode()`; `credentials(mode)`, which returns `{accountId, apiKey, signingSecret}` or null when the key is empty; `isConnectKey(key)` (`mk_` prefix); `transactionType()`; `isOnsite(method)`; `orderIdPrefix()`; `CONNECT_ENABLED = false`.
- [x] `log`: the `monei` category; `critical()` maps to `fatal`.
- [x] `api`:
  - one `monei.http` service per call;
  - headers: `Authorization: <key>` (raw), `Content-Type: application/json`, and the User-Agent (Key decisions);
  - log callbacks return only `<METHOD> <path> <status> <requestId>`;
  - functions, each taking the key explicitly: `getPayment`, `createPayment`, `capturePayment`, `cancelPayment`, `refundPayment`, `allowedPaymentMethods`, `registerApplePayDomain`, `createCustomer`, `getCustomer`, `deleteCustomer`, `deletePaymentMethod`;
  - results: `{ok:true, body}`, or `{ok:false, status, message}` (MONEI's `message`). A timeout or network error gives `{ok:false, status:0}`. Nothing throws.
- [x] Unit tests (mocked `dw/svc`):
  - two calls with two keys each send their own key;
  - the User-Agent for version `2.0.0-beta.1` and `compatibilityMode` 2207 is `MONEI/Salesforce/2.0.0-beta.1 (compat 22.7)`;
  - a 400 body `{"status":"BadRequestError","statusCode":400,"message":"The order \"X\" has already been paid"}` gives `{ok:false, status:400, message:<that text>}`;
  - the request and response log messages of a `getPayment` whose response holds a `paymentToken`, an email and `pk_test_x` contain none of them.
  - Bugs caught: the live key used for a test-mode order; MONEI cannot attribute payments, or sees `compat 2207`; refusal texts lost (task 11 maps them); keys, tokens or PII written to the service log.
- [x] `pnpm test` passes.

### Task 5: Callback signature check

**Files:**
- Create: `cartridges/int_monei/cartridge/scripts/monei/signature.js`, `test/unit/int_monei/signature.test.ts`

- [x] Read `monei-node-sdk` `verifySignature` and the signing-v2 plan (Context) for the exact v1 and v2 inputs and the header grammar.
- [x] `verify(rawBody, header, credentials)`:
  - a `pk_` key checks v1 with the API key;
  - an `mk_` key checks any `v2` value with the signing secret;
  - it returns `{ok:true}` or `{ok:false}`, and never throws;
  - it compares in constant time (hex compare with no early exit).
- [x] Unit tests with literal fixtures computed outside the code:
  - a valid v1 header verifies;
  - a header with two `v2` values verifies when the second one matches (a secret roll);
  - a valid v2 header fails for a `pk_` store;
  - one body byte changed, a missing header, no `v1=`, and a `v1` with no `=`: each fails, with no throw;
  - a UTF-8 body containing `José Peña` verifies against its fixture.
  - Bugs caught: forged callbacks accepted (the 1.x defect); Connect stores failing during a secret roll; a malformed header crashing the endpoint; non-ASCII names breaking verification.
- [x] `pnpm test` passes.

### Task 6: Payment request from an order

**Files:**
- Create: `cartridges/int_monei/cartridge/scripts/monei/payload.js`, `test/unit/int_monei/payload.test.ts`

- [x] `build(order, request)` as in Technical Details > Payment request, without `customerId` (task 12 adds it). It throws `UnsendablePayment` with a reason for a currency without 2 decimals, an invalid `orderId`, or an amount of 0.
- [x] Unit tests:
  - EUR 19.99 gives `amount` 1999;
  - JPY throws;
  - prefix `stg_` with order `00001234` gives `orderId` `stg_00001234`;
  - an order number with a space throws;
  - the wallet gives `["applePay","googlePay"]`, MB WAY gives `["mbway"]`, Multibanco gives `["multibanco"]`;
  - card with transaction type AUTH sends `AUTH`; Bizum, MB WAY and Multibanco with AUTH send `SALE`;
  - with the injected clock at 1796119200 (2026-12-01T10:00:00Z), a card request has `expireAt` 1796122800 (Unix seconds, OpenAPI `Payment-ExpireAt`); Multibanco has none;
  - `metadata` holds the order number and token, and `completeUrl`, `failUrl` and `cancelUrl` contain no token;
  - a saved-card order sends that card's `creditCardToken` and no `generatePaymentToken`.
  - Bugs caught: the amount off by one cent (float truncation); MONEI 400 for an unknown method value; AUTH for a method that cannot hold; a callback that cannot open the order; the order token leaking through URLs; abandoned hosted payments that never expire; a token generated twice.
- [x] `pnpm test` passes.

### Task 7: Status sync

**Files:**
- Create: `cartridges/int_monei/cartridge/scripts/monei/sync.js`, `test/unit/int_monei/sync.test.ts`

- [x] `sync(order, opts)` exactly as in Solution Overview > `sync`, without the wallet effect (task 13 adds it).
- [x] Unit tests (in-memory `dw`, mocked `api`), one per distinct branch:
  - **CREATED orders:**
    - SUCCEEDED: placed, PAID, CONFIRMED, READY, and `app.monei.order.placed` called once;
    - SUCCEEDED with `moneiFraudStatus` `flag`: NOT_CONFIRMED;
    - AUTHORIZED: NOT_PAID;
    - PENDING: unchanged;
    - FAILED: without `reopenBasket`, still CREATED with `moneiStatus` FAILED; with it, failed;
    - REFUNDED with `reopenBasket`: failed, critical log;
    - PARTIALLY_REFUNDED: placed PAID, critical log.
  - **FAILED order + SUCCEEDED:** still FAILED, critical log.
  - **Placed orders:**
    - placed and PAID + SUCCEEDED (the callback after Return): `app.monei.order.placed` called zero times;
    - placed NOT_PAID + SUCCEEDED, PARTIALLY_REFUNDED, or REFUNDED: PAID;
    - placed AUTHORIZED + EXPIRED: still placed, `moneiStatus` EXPIRED, critical log;
    - placed AUTHORIZED + AUTHORIZED (every reconcile run): no note, no email, no write.
  - **CANCELLED order + SUCCEEDED:** critical log, no status change.
  - **PAID_OUT:** no-op, warning.
  - **`placeOrder` returns ERROR:** `moneiPlaceError` set, no CONFIRMED, no email.
  - **Checks:**
    - amount 1234 against an order of 12.35: no change, critical log;
    - currency mismatch: no change;
    - a callback payment id that is not the bound one: no change.
  - **Binding and keys:**
    - an unbound order and a payment with a matching `orderId`: bound and placed;
    - a site in live mode and an order with `moneiMode` test: the fetch uses the test key.
  - **Race:** a competing write (the order placed by another writer) before the commit gives `ConflictError`, with no second `placeOrder` and no hook call.
  - **Mode:** a test-mode payment (`livemode:false`) for an order with `moneiMode` live: no change, critical log.
  - **Post-auth gate:** `moneiPostAuth` `pending` + SUCCEEDED: not placed; `approved`: placed; reconcile on a `pending` order 11 min old with a SUCCEEDED payment: not placed, `moneiPlaceError` `POST_AUTH_UNKNOWN`, critical log. On one order: a callback binds and records SUCCEEDED while `pending` (not placed); the prepend then records `approved`; the next sync with the same SUCCEEDED status places it.
  - **Place error guard:** after `placeOrder` returned ERROR, a second SUCCEEDED sync (Return or Notify) makes no `placeOrder` call.
  - **Forward only:** an order with `moneiStatus` SUCCEEDED and PAID, then a stale fetch of AUTHORIZED: no write.
  - **Effects:** the writer whose placing commit succeeds (it also sets `moneiEmailClaimed`) calls the hook exactly once; a writer that loses the placing commit sends nothing; the hook throws after the commit: a critical log, and a later sync of the placed order sends nothing; a sync where the hook is not registered sends nothing.
  - Bugs caught:
    - an unpaid or fully refunded order shipped;
    - a paid order never placed or never recorded;
    - an order emailed but not placed, or a confirmation email on every callback;
    - a tampered or mismatched payment applied;
    - a saved-card charge lost after a create timeout;
    - open test orders broken by a mode switch;
    - a race that places twice;
    - a decline that empties the buyer's cart when the callback comes first.
- [x] `pnpm test` passes.

### Task 8: SFRA pay flow, server side

**Files:**
- Create:
  - `cartridges/int_monei/cartridge/scripts/monei/checkout.js`
  - `cartridges/int_monei_sfra/hooks.json`
  - under `cartridges/int_monei_sfra/cartridge/`:
    - `scripts/hooks/payment/processor/monei.js` (`Handle`, `Authorize`), `scripts/hooks/payment/processor/monei_form_processor.js`, `scripts/hooks/moneiOrderPlaced.js`
    - `controllers/CheckoutServices.js`, `controllers/Checkout.js` (append: the MONEI error), `controllers/Monei.js` (`Return`)
    - `templates/default/monei/{pending,neutral,failed,confirmRedirect}.isml`, `templates/resources/monei.properties` (+ `_es`, `_pt`)
  - tests: `test/unit/int_monei/checkout.test.ts`, `test/unit/int_monei_sfra/placeOrder.test.ts`, `test/unit/int_monei_sfra/return.test.ts`, `test/unit/int_monei_sfra/handle.test.ts`
- Modify: `cartridges/int_monei_sfra/package.json` (`"hooks": "./hooks.json"`)

- [x] Implement, following Flow steps 1-3 and 5:
  - `processForm` / `savePaymentInformation`, and `Handle`;
  - `checkout.authorize` (`Authorize` delegates to it);
  - the PlaceOrder prepend;
  - `checkout.returnOutcome`, `Monei-Return`, and the `Checkout-Begin` append;
  - `moneiOrderPlaced`: `request.setLocale(order.customerLocaleID)`, then `COHelpers.sendConfirmationEmail(order, order.customerLocaleID)`.
- [x] Unit tests:
  - `checkout.authorize`:
    - a create answer with id `abc` binds `transactionID` `abc`, with `moneiMode`, `moneiOrderId`, `moneiFraudStatus` (`flag` from `request.custom`) and `moneiPostAuth` `pending` committed before the call;
    - an existing binding `xyz` and a create answer `abc`: `xyz` kept, note and critical log;
    - a create answer with an id and status FAILED: `{error:true}`;
    - a callback that bound `abc` with `moneiStatus` SUCCEEDED while the create was in flight: the create answer (PENDING) keeps SUCCEEDED; a conflict on that write is retried once;
    - a create 200 with status FAILED returns `{error:true}`;
    - a 400 returns `{error:true}`;
    - a 503 returns `{error:false}`, unbound;
    - a timeout returns `{error:false}`, unbound, and keeps `moneiOrderId`.
  - `checkout.returnOutcome`:
    - PENDING + `CONFIRM` with the cancel accepted (re-fetch CANCELED): `failed`, order failed;
    - PENDING + `CONFIRM`, cancel 400 and re-fetch still PENDING: `pending`, order CREATED;
    - PENDING + `CONFIRM`, cancel 400 and re-fetch FAILED: `failed`, basket reopened;
    - PENDING + `COMPLETE`: `pending`, no cancel call;
    - a competing write (the callback's `moneiStatus` FAILED) before the first commit: the second `sync` fails the order with the basket reopened.
  - PlaceOrder prepend:
    - a non-MONEI basket calls `next()` only;
    - no `x-requested-with`: 403, no order;
    - `privacyCache` `fraudDetectionStatus` set: refused, no order;
    - a failed product validation: no order, no MONEI call;
    - fraud `fail`: no order, no MONEI call, `fraudDetectionStatus` set;
    - fraud `flag`: `request.custom.moneiFraudStatus` is `flag` when `Authorize` runs;
    - `app.post.auth` returns `{error:true}` with a PENDING payment: the MONEI payment is cancelled, the order failed, the hook's result answered; with a SUCCEEDED saved-card payment: no cancel call, critical log, order failed; `{error:false}`: the flow goes on; `{error:'blocked'}`: refused like `true`;
    - with 5 pairs already in `session.privacy.moneiOrders`, a sixth order drops the oldest and keeps the new one;
    - a MONEI basket: answers `continueUrl` = `Monei-Pay` with `orderID` and `orderToken`, appends the pair to `session.privacy.moneiOrders`, runs `app.post.auth`, sets `moneiPostAuth` `approved`, and never calls `placeOrder`;
    - `app.post.auth` throws: treated as a refusal (cancel or critical log, order failed);
    - an `Authorize` error with `app.post.auth` returning `{error:true, errorMessage:'x'}`: `failOrder` runs once (by `handlePayments`), no cancel call, the hook's result is answered, and nothing is added to `session.privacy.moneiOrders`; with the default hook (no `error`): the payment-stage error is answered;
    - an unbound order (create timeout) with `moneiSavedCardUUID` and `app.post.auth` `{error:true}`: the order is failed and a critical log "may be charged" is written.
  - Return:
    - an order not in `session.privacy.moneiOrders`: neutral page, no MONEI call;
    - a callback that recorded FAILED first, then Return: the order is failed with `failOrder(order, true)` and the redirect goes to the payment stage with `moneiError` set;
    - a placed order: renders the auto-POST to `Order-Confirm`;
    - an order reconcile already failed: no `failOrder` call, `monei/failed.isml` rendered, and the buyer's other basket untouched; a `failOrder` result without a `basket`: the same page.
  - `Checkout-Begin` append: `moneiError` reaches the view data on the first visit and is gone on the second.
  - Handle:
    - a current-mode `MONEI_CARD` UUID with a token is kept; a `CREDIT_CARD` entry, or another mode's entry, is dropped;
    - a registered card buyer's `moneiSaveCard` is stored; it is ignored for Bizum;
    - a zero-total basket is refused.
  - Bugs caught:
    - the prepend hijacks other methods, skips base validations or merchant hooks, or retries past a fraud refusal;
    - a cross-site POST charges a saved card;
    - an order is placed before MONEI confirms (the 1.x defect);
    - a 5xx fails an order whose saved card may be charged;
    - another buyer's order is read or advanced;
    - a buyer is stuck after a processor-refused cancel;
    - a decline message is never shown, or shown forever;
    - a token is generated for a non-card method;
    - a foreign wallet entry is paid.
- [x] `pnpm test` passes.

### Task 9: Onsite pay page, payment options and summary templates

**Files:**
- Modify: `cartridges/int_monei_sfra/cartridge/controllers/Monei.js` (`Pay`), `test/harness/server.ts` (`/return` calls `checkout.returnOutcome` and `/_test/order/create` authorizes orders), and the `Order` metadata, `payload` and `checkout` to persist the transaction type.
- Create:
  - `cartridges/int_monei_sfra/cartridge/templates/default/monei/pay.isml`
  - `cartridges/int_monei_sfra/cartridge/templates/default/checkout/billing/paymentOptions/{paymentOptionsTabs,paymentOptionsContent,paymentOptionsSummary}.isml`: base branches plus MONEI branches (method tabs, `moneiSavedCards` when present, the save checkbox for registered card buyers, the `moneiError` alert). No amount and no token.
  - `cartridges/int_monei_sfra/cartridge/client/default/js/moneiPay.js`, `cartridges/int_monei_sfra/cartridge/client/default/js/moneiCheckout.js` (initial tab and AJAX summary), and `cartridges/int_monei_sfra/cartridge/client/default/scss/monei.scss`.
  - tests: `test/unit/int_monei_sfra/pay.test.ts`, `test/unit/int_monei_sfra/payContract.test.ts`, `e2e/fixtures/onsite.ts`, `e2e/specs/onsite.spec.ts`, and `e2e/utils/paypal.ts`.

- [x] `Monei-Pay` as in Flow step 4. `pay.isml` puts `paymentId`, the method, the language, `transactionType` and the return URL in `data-monei-*` attributes, and loads `https://js.monei.com/v3/monei.js`. `moneiPay.js` reads only those attributes.
- [x] Unit tests:
  - `Monei-Pay` access: a posted token that differs from the stored one, or an order not in the session, gives 404 and no MONEI call.
  - `Monei-Pay` routing:
    - onsite card + `CONFIRM`: renders `pay.isml`;
    - hosted card + `CONFIRM`: 302 to `redirectUrl`;
    - `CHALLENGE`: 302 to its `redirectUrl`;
    - no `nextAction`: 302 to `Monei-Return`;
    - unbound: the pending page.
    - PayPal AUTH: stays AUTH on the pay page if the site switches to SALE after authorize.
  - `payContract.test.ts`: the `data-monei-*` names in `pay.isml` equal the ones `moneiPay.js` reads, and the PayPal mount has no element id `monei-paypal`.
  - Bugs caught: the pay page opened for someone else's order; onsite buyers sent to the hosted page, or the reverse; a second confirm on an abandoned 3DS; a saved card paid at create stuck on the pay page; template and script drift breaking every onsite payment; the PayPal SDK clobbered.
- [x] Harness specs. `e2e/fixtures/onsite.ts` renders `pay.isml`'s data contract for a payment created through `checkout.authorize` on an in-memory order.
  - onsite card with 3DS: MONEI SUCCEEDED, with the cardholder name sent;
  - onsite declined card (the challenge card with a failed 3DS): `/return` gives `failed`;
  - a card-number typo shows the component error and stays on the page;
  - onsite Bizum: SUCCEEDED;
  - onsite PayPal: SUCCEEDED (1 retry on CI);
  - wallet: the payment request component mounts with no page error. No automation can approve a wallet sheet.
- [x] `pnpm test` and `pnpm e2e` pass.

### Task 10: Callback endpoint and reconcile job

**Files:**
- Create: `cartridges/int_monei/cartridge/scripts/monei/notify.js`, `cartridges/int_monei/cartridge/scripts/jobs/reconcile.js`, `metadata/jobs.xml` (`MONEI-Reconcile`)
- Modify: `cartridges/int_monei_sfra/cartridge/controllers/Monei.js` (`Notify`), `test/harness/server.ts` (`/notify`, recording each result's path), `api.js` (cancel sends an empty JSON object), `checkout.js` (clears a stale saved-card selection when no token is sent), and `test/unit/int_monei/checkout.test.ts`.
- Create: `test/unit/int_monei/notify.test.ts`, `test/unit/int_monei/reconcile.test.ts`, `test/unit/int_monei_sfra/notifyRoute.test.ts`, `e2e/fixtures/hosted.ts`, `e2e/specs/hosted.spec.ts`, `e2e/specs/callback.spec.ts`

- [x] `notify.handle(rawBody, header)` returns `{status, path}` (Flow step 6; `path` is null for a 400). `Monei-Notify` reads `request.httpParameterMap.requestBodyAsString`, calls it, and sets the status code with an empty body. The reconcile job follows Flow step 7.
- [x] Unit tests:
  - Parsing: a body with no string `id`: 400, `path` null, no MONEI call.
  - Verified path (each row asserts `path` = `verified`):
    - a signed `pk_` SUCCEEDED callback for a placed NOT_PAID order: PAID (the fallback could not reach a placed order);
    - a signed `pk_` callback whose fetch times out: 503, order unchanged;
    - a fetch 404: 200, critical log;
    - no such order (`getOrder(no, token)` returns null): 200;
    - `sync` throws `ConflictError`: 503;
    - an `mk_` store with a valid `v2`: fetched and synced with the `mk_` key;
    - `livemode:false` on a live-mode site: verified with the test credentials;
    - a fetched `livemode` different from the chosen mode: 200, no change, critical log.
  - Fallback path:
    - an unsigned callback naming a placed order: `getOrder(no)` throws `SecurityException` in `test/dw` (as on SFCC), and the answer is 200, no MONEI call;
    - a body `orderId` without the current prefix: 200, no MONEI call;
    - a random `id` for a CREATED order (fetch 404): 200, warning, no critical log;
    - an `mk_` store, `v1`-only callback naming a CREATED unbound order whose payment is SUCCEEDED: fetched with the order's mode key, bound and placed;
    - an unsigned callback naming a CREATED order but carrying another order's payment `id`: no change (binding check), a warning and no critical log;
    - the test mode's key is empty and the body has `livemode:false`: fallback path; the order's mode key is empty too: 200, critical log, no 500.
  - Reconcile:
    - selects a placed AUTHORIZED order and a 3-min-old CREATED order;
    - does not select a 1-min-old CREATED order, a placed SUCCEEDED order, an order 40 days old, or one with `moneiPlaceError`;
    - a CREATED order with `moneiStatus` FAILED: failed when 31 min old, unchanged when 29 min old;
    - a bound CREATED order with `moneiStatus` PENDING 31 min old (Multibanco): stays CREATED;
    - an unbound order: unchanged at 45 min, failed at 61 min, with a critical log when a saved-card token was sent;
    - the job uses `processOrders` with the selection query (Flow step 7), and every order the in-memory `processOrders` yields is synced once; 1200 matching orders are all processed (no 1000 cap);
    - one order's fetch error, or a `ConflictError`, does not stop the next.
  - Bugs caught:
    - forged callbacks change an order;
    - a Connect store's downgraded callbacks are dropped, so a saved-card charge on an unbound order is never recorded;
    - callbacks for open test orders are refused after a switch to live;
    - a test callback settles a live order;
    - "Limit Storefront Order Access" blocks callbacks;
    - MONEI is not told to retry a transient error;
    - abandoned orders hold stock;
    - reconcile polls everything, nothing, or blocked orders forever.
- [x] Harness specs:
  - hosted card with 3DS: the order is placed and PAID, and the MONEI payment's `traceDetails.userAgent` starts with `MONEI/Salesforce/`;
  - hosted declined card: `/return` gives `failed`;
  - hosted cancel: `/return` gives `failed`, MONEI CANCELED;
  - hosted PayPal: placed (1 retry on CI);
  - callback only (`/return` never opened): the real signed callback through the tunnel places the order, through the `verified` path (`server.ts` records each `/notify` result per order number; `order/read` returns that order's paths).
  - Bugs caught: a real callback refused by the signature or the tunnel host; an order that depends on the buyer returning; a hosted cancel that strands the buyer.
- [x] `pnpm test` and `pnpm e2e` pass.

### Task 11: Operations and the BM order panel

**Files:**
- Create: `cartridges/int_monei/cartridge/scripts/monei/operations.js`, `cartridges/bm_monei/cartridge/bm_extensions.xml` (the MONEI menu with the Orders action), `cartridges/bm_monei/cartridge/controllers/MoneiOrders.js`, `cartridges/bm_monei/cartridge/templates/default/monei/orders/` (search, detail), `cartridges/bm_monei/cartridge/templates/resources/monei_bm.properties` (+ `_es`)
- Modify: `test/harness/server.ts` (`/_test/op/*`)
- Create: `test/unit/int_monei/operations.test.ts`, `test/unit/bm_monei/orders.test.ts`, `e2e/specs/operations.spec.ts`

- [x] Implement `operations` and the BM panel exactly as in Technical Details > Operations.
- [x] Unit tests (mocked `api`):
  - **capture:**
    - AUTHORIZED, but the answer is not SUCCEEDED: refused, order unchanged;
    - SUCCEEDED: no call, ok;
    - a CREATED or CANCELLED order: refused, no MONEI call;
    - an order with `moneiMode` test on a live site: uses the test key.
  - **refund on a CREATED `moneiPlaceError` order:** sent, and the order stays CREATED (no `sync`).
  - **cancel:** EXPIRED makes no call; a CREATED order is refused with no MONEI call.
  - **refund:**
    - 600 on a payment of 1000 with `refundedAmount` 500: refused before any call;
    - exactly 500 on that payment: sent;
    - 0: refused;
    - REFUNDED: refused;
    - an answer whose `refundedAmount` did not grow: refused;
    - a SUCCEEDED payment of 1000 with no `refundedAmount` field: a refund of 1000 is sent.
  - **retry mapping:** MONEI 400 `Request is in progress, please try again later` and a 409 both map to `operation.retry`.
  - Bugs caught: an unpaid order marked paid; a capture on a cancelled order; the live key used on a test order; an off-by-one in the refund cap; a refund recorded that MONEI did not make.
- [x] BM controller unit tests: a POST without a valid CSRF token makes no MONEI call; the detail view of a CREATED order whose payment is SUCCEEDED leaves it CREATED. Bugs caught: cross-site requests refund money; BM places an order with no confirmation email.
- [x] Harness specs:
  - AUTH card, then capture: MONEI SUCCEEDED, order PAID;
  - AUTH card, then cancel: MONEI CANCELED;
  - SALE card, a refund of half, then the rest 4 s later: MONEI PARTIALLY_REFUNDED, then REFUNDED, and its refund list equals the two amounts.
- [x] `pnpm test` and `pnpm e2e` pass.

### Task 12: MONEI Customers service and cleanup job

**Files:**
- Create: `cartridges/int_monei/cartridge/scripts/monei/customers.js`, `cartridges/int_monei/cartridge/scripts/jobs/customerCleanup.js`
- Modify: `cartridges/int_monei/cartridge/scripts/monei/payload.js` (`customerId`), `cartridges/int_monei/cartridge/scripts/monei/checkout.js` (stale-customer retry), `metadata/jobs.xml` (`MONEI-CustomerCleanup`), `test/harness/server.ts` (`/_test/profile/create`, `/_test/profile/delete`, `/_test/job/customerCleanup`, `/_test/customer/read`, `/_test/customer/deleteRemote`, `customerNo` on `order/create`)
- Create: `test/unit/int_monei/customers.test.ts`, `e2e/specs/customers.spec.ts`

- [x] Implement the service, mapping, re-check, retry and job exactly as in Technical Details > Customers.
- [x] Unit tests:
  - contract tests 1-8, 10-12 and 14, each naming the contract's bug. Test 9 (each client sends its own key) is covered by task 4's `api` test;
  - the stale retry drops `generatePaymentToken`;
  - the cleanup job:
    - a row whose profile exists: no call;
    - a row whose profile is gone: deleted through `deleteCustomer` (one wiring case). The failure branches are contract tests 5 and 7.
  - Bugs caught: the contract's; every live buyer's MONEI customer (and saved cards) deleted nightly.
- [x] Harness spec:
  - a logged-in buyer's payment carries a `customerId` that MONEI knows;
  - after the MONEI customer is deleted (`/_test/customer/deleteRemote`, which calls the MONEI API with the harness key), the next payment succeeds without it, and the mapping is replaced (contract check c);
  - deleting the in-memory profile and running the cleanup job deletes the MONEI customer (404 on get).
- [x] `pnpm test` and `pnpm e2e` pass.

### Task 13: Saved cards

**Files:**
- Create: `cartridges/int_monei/cartridge/scripts/monei/wallet.js`, `cartridges/int_monei_sfra/cartridge/controllers/PaymentInstruments.js`
- Modify: `cartridges/int_monei/cartridge/scripts/monei/sync.js` (call `wallet.saveFromPayment` after the commit that placed the order), `cartridges/int_monei_sfra/cartridge/controllers/Checkout.js` (`moneiSavedCards`), `test/harness/server.ts` (`/_test/wallet/read`, `/_test/wallet/delete`, `/_test/payment/createWithToken`, `saveCard` and `savedCardUUID` on `order/create`)
- Create: `test/unit/int_monei/wallet.test.ts`, `test/unit/int_monei_sfra/paymentInstruments.test.ts`, `e2e/specs/saved-cards.spec.ts`

- [x] Implement `wallet.saveFromPayment`, `wallet.listForCheckout`, the `Checkout-Begin` addition, the `DeletePayment` append, and the `AddPayment`/`SavePayment` prepends, as in Technical Details.
- [x] Unit tests:
  - `saveFromPayment`:
    - a second SUCCEEDED sync of the same payment adds no second entry;
    - a guest order with a token adds nothing;
    - a registered buyer whose instrument lacks `moneiSaveCard` adds nothing;
    - a payment with no customer ID adds nothing;
    - `card.expiration` 2048544000 gives month 12, year 2034, plus brand, last4, `moneiMode`, `moneiAccountId` and `moneiCustomerId`.
  - `listForCheckout` leaves out entries of another mode or account.
  - `Checkout-Begin` append: a registered buyer gets `moneiSavedCards`; a guest (no profile) gets an empty list and no error.
  - Checkout and `DeletePayment` use the card's owner even with another MONEI customer mapped on the current site. Delete uses the card's mode key and removes the entry even when MONEI answers 500.
  - `SavePayment` POST: with `CREDIT_CARD` inactive and `MONEI_CARD` active, 404 and no wallet change; with `CREDIT_CARD` active, `next()`.
  - Bugs caught:
    - duplicate cards;
    - a card saved without consent, or to no one;
    - a wrong expiry;
    - another account's card offered;
    - a card left live at MONEI after the buyer deletes it;
    - a raw card number accepted, or a store's own card processor broken.
- [x] Harness spec:
  - a 3DS card payment with "save card" adds one wallet entry with the MONEI token;
  - a second order with that saved card reaches SUCCEEDED;
  - the token is read with `wallet/read` before the delete; after the delete, `/_test/payment/createWithToken` (a direct MONEI create with that raw token and the customer id) gets MONEI 400 `Invalid payment method` (contract check a).
- [x] `pnpm test` and `pnpm e2e` pass.

### Task 14: BM settings page and Apple Pay domain

**Files:**
- Create: `cartridges/bm_monei/cartridge/controllers/MoneiSettings.js`, `cartridges/bm_monei/cartridge/templates/default/monei/settings.isml`, `cartridges/int_monei_sfra/cartridge/controllers/RedirectURL.js`, `cartridges/int_monei_sfra/cartridge/scripts/monei/applePayDomainAssociation.js` (a committed string: the content of `https://assets.monei.com/apple-pay/apple-developer-merchantid-domain-association/`)
- Modify: `cartridges/bm_monei/cartridge/bm_extensions.xml` (Settings action)
- Create: `test/unit/bm_monei/settings.test.ts`, `test/unit/int_monei_sfra/redirectUrl.test.ts`

- [x] Implement the settings page, key probe and domain registration as in Technical Details > Credentials. The `RedirectURL-Start` prepend answers 200 with the file body for the origin `/.well-known/apple-developer-merchantid-domain-association`, and calls `next()` otherwise.
- [x] Unit tests:
  - a save POST without a CSRF token stores nothing and sends no probe;
  - a `pk_live_` key saved for test mode is refused;
  - a probe answering 401, or a probe timeout, saves nothing;
  - a probe answering 400 saves;
  - saving with the wallet enabled registers `httpsHostName`, and a MONEI 4xx there still saves, with a warning;
  - the domain route answers 200 with the file and no redirect, and any other origin calls `next()`.
  - Bugs caught: an attacker's key saved cross-site; a live key used in test mode; an unverified key saved during an outage; Apple Pay never verifiable; a broken storefront redirect handler.
- [x] `pnpm test` passes.

### Task 15: Connect with MONEI (cartridge side)

**Files:**
- Create: `cartridges/int_monei/cartridge/scripts/monei/connect.js`, `cartridges/bm_monei/cartridge/controllers/MoneiConnect.js`, `cartridges/bm_monei/cartridge/templates/default/monei/connectResult.isml`
- Modify: `MoneiSettings.js`, `settings.isml` and the BM bundles (gated controls and status), `bm_extensions.xml` (Connect pipeline nodes), `custom-objecttype-definitions.xml` (state redirect URI), and the `dw/svc` test doubles (OAuth authentication mode).
- Create: `test/unit/int_monei/connect.test.ts`, `test/unit/bm_monei/connect.test.ts`

- [x] Implement start, callback, exchange, swap and disconnect exactly as in Technical Details > Credentials and Connect. `client_id` is `salesforce`.
- [x] Unit tests:
  - **PKCE and start:**
    - the S256 challenge of the verifier `dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk` is `E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM` (RFC 7636, appendix B);
    - the start redirect has `client_id=salesforce`, `code_challenge_method=S256` and the BM callback as `redirect_uri`.
  - **Callback and exchange:**
    - a state row older than 20 min is refused;
    - a second use of a state is refused;
    - the exchange body's `redirect_uri` equals the start value;
    - the `monei.oauth` request and response log messages contain no `code`, verifier, key or secret.
  - **Key swap:**
    - an exchange whose live key fails the probe keeps the old live key and applies the proven test key;
    - an `mk_test_` key returned for live is refused;
    - an empty `signingSecret` gives `keyRejected`.
  - **Disconnect and CSRF:**
    - with a manual `pk_` test key and a Connect `mk_` live key, Disconnect clears the live key and secret and leaves the test key untouched;
    - start or Disconnect without CSRF changes nothing.
  - Bugs caught:
    - the broker refuses every connect or every exchange;
    - a connect hijacked or replayed;
    - OAuth secrets in logs;
    - a broken or wrong-mode key replacing a working one;
    - a key with no secret making every callback fail;
    - Disconnect wiping manual keys.
- [x] `pnpm test` passes.

### Task 16: Broker client `salesforce` (authorization-service and dependents)

**Files (other repos, each on its own branch and PR):**
- `common`: add `salesforce` to `API_KEY_INTEGRATIONS`; `integrationKeyScopesOf`; the GraphQL enum.
- `authorization-service`:
  - `src/broker/integrations.ts`: the client entry, and an optional `prefix: RegExp` per callback form. When `prefix` is set, `callbackProblem` checks the prefix with it and skips the depth, dot and segment checks for that prefix.
  - `integrationOffer.ts`, `integrationToken.ts`, tests, and the `@monei/common` bump.
- `account-service`, `appsync-service`, the cognito-service route fixture, dashboards `platformNames`: as the Sylius client needed (Sylius Connect plan, task 6).

- [x] ⚠️ Precondition: the user's OK to branch and push in these repos. Without it, stop with a ⚠️ note. The cartridge ships with `CONNECT_ENABLED` false. (OK given 2026-11-30: draft PRs https://github.com/MONEI/common/pull/2763, https://github.com/MONEI/authorization-service/pull/157, https://github.com/MONEI/account-service/pull/1443, https://github.com/MONEI/appsync-service/pull/1048, https://github.com/MONEI/cognito-service/pull/364, https://github.com/MONEI/dashboards/pull/1405)
- [x] The `salesforce` form: `{path: '/MoneiConnect-Callback', search: /^$/, prefix: /^\/on\/demandware\.store\/Sites-Site\/default$/}`.
- [x] Broker tests (https://github.com/MONEI/authorization-service/pull/157):
  - accepted: `https://zzrf-001.dx.commercecloud.salesforce.com/on/demandware.store/Sites-Site/default/MoneiConnect-Callback`;
  - refused as `callbackPrefix`: the same path with `Sites-RefArch-Site/en_US`;
  - still refused: a Sylius URI with 3 prefix segments (`callbackDepth`), and one with a dotted segment (`callbackDot`).
  - Bugs caught: SFCC stores cannot connect; the new rule loosens other clients.
- [x] Each repo's suite passes. PRs open only with the user's OK. (2026-12-01: `@monei/common` 14.27.0 released; CI green on each merged head; prod: https://github.com/MONEI/account-service/pull/1446, https://github.com/MONEI/appsync-service/pull/1051, https://github.com/MONEI/cognito-service/pull/367, https://github.com/MONEI/authorization-service/pull/158, https://github.com/MONEI/dashboards/pull/1406. No real Connect has run end to end yet.)

### Task 17: Customers contract v10

**Files:**
- Create: `docs/contract/customers-contract-v10.md` (an unchanged copy of the approved shared contract)

- [x] Write the Salesforce changes as in Technical Details > Customers ("Contract v10"). The draft was numbered v9; the approved shared file is v10.
- [x] Record that Medusa (`medusa-payment-monei`) checks stale customers with `customers.get` before create, instead of the 404 retry, and flag it for cleanup (Post-Completion).

### Task 18: Harness e2e CI

**Files:**
- Create: `.github/workflows/e2e.yml`
- Modify: `.github/workflows/ci.yml` (call e2e for same-repo PRs)

- [x] Triggers: nightly, manual dispatch, and `workflow_call` from `ci.yml` for same-repo PRs.
  - Fork and Dependabot PRs get no secrets: they skip, and a skip counts as passed in the aggregate `CI` job.
  - On a same-repo PR or a scheduled run, a missing `MONEI_TEST_API_KEY` fails the job.
- [x] The job installs cloudflared and runs `pnpm build`.
- [x] One literal concurrency group. Secrets: `MONEI_TEST_API_KEY` (and `MONEI_TEST_ACCOUNT_ID` if set).
- [x] Upload the report and any retained traces after tunnel shutdown. The current specs disable tracing to keep tokens and sandbox credentials out of artifacts. API keys stay in the Node processes. Logs are masked.
- [x] Actions are pinned to a SHA.
- [x] ⚠️ Precondition: the user's OK to push the branch and open the PR (public repo), and the repo secret (user OK given 2026-11-30; push and secret by the orchestrator).
- [x] The workflow passes on the PR (deferred - verified by the orchestrator after push).

### Task 19: Verify acceptance criteria

- [x] In the harness:
  - card and PayPal pay end to end, hosted and onsite;
  - Bizum pays onsite;
  - the wallet is render-only;
  - MB WAY and Multibanco have the payload unit rows only (MONEI test mode has no processor for them on the e2e account, as Sylius found).
- [x] An unsigned or forged callback never changes an order unless MONEI, asked with the store's own key, confirms the payment belongs to it. A capture or refund refused by MONEI leaves SFCC unchanged.
- [x] Every distinct branch of `sync`, every operation rule, and every contract test that applies to Salesforce has a passing test.
- [x] `pnpm lint`, `pnpm test`, `pnpm build` and `pnpm e2e` pass.

### Task 20: [Final] README, CHANGELOG, CONTRIBUTING

- [x] README:
  - status: "beta, not run on SFCC" until the SFRA e2e plan runs;
  - requirements: SFRA 7.x, compatibility mode 22.7, a public HTTPS callback URL with no redirect;
  - install: `pnpm build`; upload the three cartridges; set the site path `int_monei_sfra:int_monei:app_storefront_base` and the BM path `bm_monei:int_monei`; rename `sites/RefArch` and the job `site-id`, then import `metadata/`; assign the BM module to a role; enable the jobs;
  - setup: Connect or manual keys; a distinct `orderId` prefix per store or staging copy on one MONEI account; methods and onsite/hosted; AUTH and capture; refunds; Apple Pay domains;
  - how it works: status from MONEI, the callback, the reconcile job;
  - customers and saved cards;
  - limits: the Known gaps; the BM order-cancel gap; Disconnect does not revoke; the template overrides to merge with a storefront's own.
- [x] CHANGELOG `2.0.0-beta.1`: a rewrite. 1.x ids are not kept, and nothing is migrated.
- [x] CONTRIBUTING: the commands and the `e2e/.env` setup.

## Post-Completion

*Each item needs the user's OK or systems outside this repo. No checkboxes.*

- **Release (user OK for each step):** merge the PR; run `pnpm build`; tag `v2.0.0-beta.1`; publish a GitHub release with a zip of the built `cartridges/` plus `metadata/`. `v2.0.0` waits for `docs/plans/20261130-salesforce-monei-v2-sfra-e2e.md`. Done 2026-12-01: https://github.com/MONEI/MONEI-Salesforce-Commerce-Cloud/pull/26 merged as 33117d5; pre-release https://github.com/MONEI/MONEI-Salesforce-Commerce-Cloud/releases/tag/v2.0.0-beta.1 with `monei-salesforce-2.0.0-beta.1.zip`.
- **Customers contract v10:** approved 2026-12-01; send later changes to the integration plugins plan thread, which owns the contract.
- **Docs (MONEI docs repo, user OK before prod):** rewrite `docs.monei.com/e-commerce/salesforce/` and its Spanish twin, marked beta.
- **Medusa (user OK):** open an issue in `medusa-payment-monei` to align its stale-customer handling with the Customers contract. The card provider calls `customers.get` before creating the payment and omits `customerId` when that lookup returns 404. The contract handles HTTP 404 with `Customer not found` from create-payment by clearing the stale mapping and retrying once.
- **Sandbox and AppExchange:**
  - follow the Salesforce reply, which the scheduled task in the brainstorm thread watches;
  - if the ISV partner program is still free, join it to get partner On-Demand Sandboxes, then run the SFRA e2e plan;
  - the AppExchange listing comes after `v2.0.0`.
- **Trello:** keep https://trello.com/c/uvRyE6oj in step through the `feature-card` skill.
