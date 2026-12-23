# MONEI cartridge for SFRA 2.0.0: storefront e2e on an SFCC sandbox

Trello: https://trello.com/c/uvRyE6oj

## Overview

- This is the second part of `docs/plans/completed/20261130-salesforce-monei-v2.md`. **Read that file first.** Its Context, Development Approach, Solution Overview, Technical Details and Known gaps apply here unchanged. A reference like "task 8" means a task in that file.
- This plan verifies what the first plan could only stub:
  - the SFRA hooks (form processor, processor, `app.monei.order.placed`) and the `CheckoutServices-PlaceOrder` prepend under real SFRA 7.x, including base checkout JS POSTing to `continueUrl`;
  - the ISML overrides and client JS on the real checkout;
  - real `Transaction` and optimistic-lock behaviour, plus "Limit Storefront Order Access" in callbacks;
  - byte-exact callback bodies with non-ASCII text;
  - the BM screens, CSRF, jobs and the metadata import;
  - the Apple Pay `RedirectURL` route.
- It runs Playwright against an SFRA storefront and Business Manager on a real SFCC sandbox. Payments go to the MONEI test API.
- **Blocked until a sandbox exists.** On 2026-11-30, MONEI had none and asked Salesforce. Start this plan only when the first plan's tasks are done and task 1's preconditions are met.
- When it passes, drop "beta" from the README and release `v2.0.0` (with the user's OK).

## Context (from discovery)

- There are no SFCC sandbox credentials yet. Two possible sources:
  - partner On-Demand Sandboxes (AppExchange ISV partner; the 2023 guide lists a $0 fee, to confirm);
  - a borrowed sandbox (an agency or a merchant).
- The SFRA source (`app_storefront_base`, `modules`) is under NDA in Salesforce's private GitHub repo. CI needs read access to deploy SFRA. The source is never committed here.
- Deploy tooling: `b2c-tools` / `sfcc-ci` (code upload of a code version, site import of `metadata/`, job runs). It needs an API client id and secret from Account Manager.

## Development Approach

- Regular (code first, then tests). The user's Rule 8 wins (see the first plan).
- Never print, log or commit sandbox credentials, MONEI keys or SFRA source.
- BM specs run with Playwright trace, video and screenshots off, because they type a BM password. Storefront specs may keep traces: they type only MONEI test cards and fake buyer data.

## Testing Strategy

- `pnpm e2e:sfra` runs Playwright against the sandbox storefront and BM URLs from `e2e/sfra/.env` (git-ignored).
- MONEI callbacks reach the sandbox directly, so no tunnel is needed.

## Progress Tracking

- Mark items `[x]` when done. New tasks get ➕, blockers ⚠️.

## Implementation Steps

### Task 1: Sandbox access, deploy scripts and smoke

**Files:**
- Create: `scripts/sfcc/deploy.sh`, `scripts/sfcc/import-metadata.sh`, `scripts/sfcc/setup-site.sh`, `e2e/sfra/playwright.config.ts`, `e2e/sfra/.env.example`, `e2e/sfra/README.md`, `e2e/sfra/specs/smoke.spec.ts`
- Modify: `package.json` (`deploy:sandbox`, `e2e:sfra`), `.gitignore`

- [ ] ⚠️ Precondition: these must exist:
  - a sandbox;
  - an Account Manager API client with sandbox and WebDAV rights;
  - read access to the SFRA repo;
  - `e2e/sfra/.env` from the user (instance host, client id and secret, BM test user, MONEI test key);
  - the CI secrets.

  Without them, stop with a ⚠️ note.
- [ ] `deploy.sh`:
  1. Run `pnpm build`.
  2. Upload SFRA, from a checkout of the private repo at a pinned tag outside this repo, plus our three cartridges, as one code version.
  3. Activate that code version.
  4. Set the RefArch cartridge path to `int_monei_sfra:int_monei:app_storefront_base` and the BM path to `bm_monei:int_monei`.
- [ ] `import-metadata.sh`: run the site import of `metadata/`.
- [ ] `setup-site.sh`, from env:
  - set the MONEI site preferences: test key, mode test, a run-unique `moneiOrderIdPrefix`, and `moneiOnsiteMethods` (the specs switch it per case);
  - enable the six methods;
  - assign the BM module to the test user's role;
  - enable the jobs.
- [ ] `smoke.spec.ts`: a guest pays with a hosted card and 3DS on the RefArch storefront, and the flow ends on the order confirmation page.
  - BM shows the order placed and PAID.
  - MONEI's `traceDetails.userAgent` starts with `MONEI/Salesforce/`.
  - Exactly one confirmation email is sent. Read the email through the sandbox's mail log, or through a test mailbox if the sandbox has one. If neither exists, record this as a ⚠️ gap.
  - Bugs caught:
    - base checkout JS cannot follow `continueUrl`;
    - the prepend breaks under real SFRA;
    - the hooks never load.
- [ ] `pnpm deploy:sandbox && pnpm e2e:sfra` passes.

### Task 2: Storefront checkout specs

**Files:**
- Create: `e2e/sfra/specs/checkout.spec.ts`

- [ ] Specs:
  - onsite card with 3DS;
  - onsite Bizum;
  - onsite PayPal (1 retry on CI);
  - hosted PayPal;
  - the wallet button renders;
  - a declined card returns to the payment stage with the error and a restored basket;
  - a hosted cancel returns to the payment stage with a restored basket;
  - another payment method still places orders, because the prepend calls `next()`. Use SFRA's default credit card or a gift certificate, whichever the sandbox has.
  - With the return navigation aborted (the spec closes the page once 3DS is submitted), the callback alone places the order, through the `verified` path (logged by `Monei-Notify` and read from the `monei` log), before any reconcile run. This also shows that "Limit Storefront Order Access" allows the token-based lookup.
  - A billing name `José Peña` pays, its callback takes the `verified` path, and the raw callback body logged at debug level in the sandbox contains the literal UTF-8 bytes of `é` (not `\u00e9`). This tests the byte-exact body.
  - A buyer with locale `es_ES` pays with the return navigation aborted, so the callback (a request in MONEI's session, with the default locale) places the order: the confirmation email is in Spanish. This tests `request.setLocale(order.customerLocaleID)` outside the buyer's request; the reconcile-job path shares the code and stays UNCONFIRMED.
  - Racing return and callback (smoke only; it does not count toward any acceptance criterion): the spec polls the MONEI API until the payment is SUCCEEDED, then opens the return URL at once, 5 times. Each order is placed once, with one email.
  - Bugs caught:
    - ISML or client JS is broken on the real checkout;
    - a callback is refused by the signature, the order access restriction or a redirect;
    - a decline or a cancel strands the buyer;
    - a race sends a double email.
- [ ] `pnpm e2e:sfra` passes.

### Task 3: Business Manager, jobs and Apple Pay route

**Files:**
- Create: `e2e/sfra/specs/bm.spec.ts`

- [ ] Specs:
  - The settings page saves a manual test key (the probe passes) and refuses a mistyped one.
  - Each panel action, one wiring case per route:
    - an AUTH card, then capture: MONEI SUCCEEDED, order PAID;
    - an AUTH card, then cancel: MONEI CANCELED;
    - a partial refund: MONEI PARTIALLY_REFUNDED.
  - An action POST without a CSRF token is refused.
  - An AUTH order captured directly through the MONEI API (MONEI sends no callback for a capture): run `MONEI-Reconcile`, and the order becomes PAID.
  - `/.well-known/apple-developer-merchantid-domain-association` on the storefront host answers 200 with the file and no redirect.
- [ ] `pnpm e2e:sfra` passes.

### Task 4: Customers and saved cards specs

**Files:**
- Create: `e2e/sfra/specs/customers.spec.ts`

- [ ] Specs:
  - a registered buyer pays with "save card" and gets one wallet entry, which shows the brand, last4 and expiry in "My account";
  - a second order with that saved card succeeds;
  - deleting the card in "My account" deletes it at MONEI: a payment with its token then gets 400 `Invalid payment method`;
  - "Add card" is refused while `CREDIT_CARD` is inactive;
  - deleting the customer in BM, then running `MONEI-CustomerCleanup`, deletes the MONEI customer.
- [ ] `pnpm e2e:sfra` passes.

### Task 5: Connect on the sandbox

**Files:**
- Create: `e2e/sfra/specs/connect.spec.ts`

- [ ] ⚠️ Precondition: the broker's `salesforce` client is live (main plan, task 16).
- [ ] Spec: Connect with a MONEI test account stores the `mk_test_` key and its secret. A card payment then succeeds, and its v2-signed callback places the order through the `verified` path.
- [ ] `pnpm e2e:sfra` passes.

### Task 6: SFRA e2e CI for releases

**Files:**
- Create: `.github/workflows/e2e-sfra.yml`

- [ ] Triggers: release pull requests (branch `release-X.Y.Z`) and manual dispatch only. It does not run on other PRs, because there is one sandbox and the deploy is slow.
- [ ] Concurrency group `sfcc-sandbox`.
- [ ] Secrets: the sandbox client, the SFRA repo token and the MONEI test key. A missing secret fails the job.
- [ ] Pin actions to a SHA. Do not upload BM traces.
- [ ] ⚠️ Precondition: the user's OK and the secrets.
- [ ] The workflow passes.

### Task 7: Verify acceptance criteria

- [ ] Each Known gap of the first plan that names this plan is now covered by a passing spec, or is recorded as still open in the README.
- [ ] `pnpm e2e:sfra` passes locally and in CI.

### Task 8: [Final] README

- [ ] Drop "beta, not run on SFCC". List the SFRA and compatibility-mode versions the e2e ran on. Update the Limits with what task 7 found.

## Post-Completion

Each of these needs the user's OK:
- tag `v2.0.0`;
- update the docs.monei.com page (no longer beta);
- consider the AppExchange listing.
