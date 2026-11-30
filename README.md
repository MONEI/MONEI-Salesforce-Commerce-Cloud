# MONEI for Salesforce B2C Commerce

**Status — beta, not run on SFCC.** The Node harness exercises the core cartridge against the MONEI test API. Storefront and Business Manager verification is tracked in the [SFRA end-to-end plan](docs/plans/20261130-salesforce-monei-v2-sfra-e2e.md).

## Requirements

- SFRA 7.x and Salesforce compatibility mode 22.7.
- A MONEI account with the payment methods you want to offer.
- A public HTTPS storefront URL that accepts POSTs to `Monei-Notify` without a redirect.

## Installation

1. Install the dependencies with `pnpm install`, then build the storefront assets with `pnpm build`. See [Contributing](CONTRIBUTING.md) for the Node and pnpm versions.
2. Upload `int_monei`, `int_monei_sfra`, and `bm_monei` and activate the code version. Set the site cartridge path to `int_monei_sfra:int_monei:app_storefront_base` and the Business Manager path to `bm_monei:int_monei`.
3. In a copy of `metadata/`, rename `sites/RefArch` to match your site ID and update both `site-id` values in `jobs.xml`. Import the copy in Business Manager. See the [metadata import instructions](metadata/README.md).
4. Grant the Business Manager role access to MONEI Settings and Orders for the site. Enable `MONEI-Reconcile` (every 15 minutes) and `MONEI-CustomerCleanup` (daily).
5. If your storefront customizes checkout, merge the changes from `paymentOptionsTabs.isml`, `paymentOptionsContent.isml`, and `paymentOptionsSummary.isml` under `checkout/billing/paymentOptions/` into your templates.

## Payment setup

In Business Manager, open **MONEI → Settings**. Select test or live mode and enter the MONEI account ID and matching manual API key (`pk_test_` or `pk_live_`). Settings checks each new key before saving. Keep the credentials for both modes while you still have orders to settle in either mode.

**Connect with MONEI** is disabled in this beta. Once enabled in a release, it can provision keys and signing secrets in Business Manager. Disconnect clears the connected credentials from Salesforce. To revoke those keys at MONEI, use the MONEI dashboard.

Give each store or staging copy on the same MONEI account a distinct order ID prefix. Use up to 20 letters, digits, underscores, or hyphens. The prefix and Salesforce order number together must fit within 40 characters. Wait until all open orders have settled before changing the prefix.

Enable the methods you offer under **Merchant Tools → Ordering → Payment Methods**. All six can use MONEI's hosted checkout. Select card, Bizum, PayPal, or Apple Pay / Google Pay in the onsite settings to show their monei.js components on your storefront. MB WAY and Multibanco use hosted checkout.

Choose `SALE` to capture immediately or `AUTH` to authorize card, PayPal, and wallet payments for later capture. Bizum, MB WAY, and Multibanco always use `SALE`. MONEI payments require a positive amount in a currency with two decimal places.

With the wallet method enabled, saving settings registers the site's primary HTTPS host for Apple Pay in the selected mode. Register any additional storefront domains with MONEI. Each domain must serve `/.well-known/apple-developer-merchantid-domain-association` over HTTPS. The cartridge serves the association file through `RedirectURL`. A registration warning leaves your settings saved.

## Orders, capture, and refunds

Salesforce uses the payment status it fetches from MONEI when the buyer returns, when `Monei-Notify` receives a callback, and when `MONEI-Reconcile` runs. The callback checks the signature and fetches the payment. If the signature cannot be verified, it can update only an eligible CREATED order after the MONEI API confirms the payment matches the order. Reconcile checks CREATED orders and placed orders awaiting capture.

In **MONEI → Orders**, search by Salesforce order number to view the payment, capture or cancel an authorization, or issue a full or partial refund up to the remaining refundable amount. An AUTH order is placed as unpaid and is marked paid after capture. Jobs can call `capture`, `cancel`, and `refund` in `int_monei/cartridge/scripts/monei/operations.js`. The script API takes the refund amount in minor units.

Cancelling the Salesforce order in Business Manager leaves the MONEI hold open. Use **Cancel** in **MONEI → Orders** to release it. For an order still in CREATED with a placement error, use the MONEI dashboard. An unreleased card hold expires after seven days.

## Customers and saved cards

Signed-in shoppers are linked to a MONEI customer for the current site, account, and mode. They can opt in to save a card while paying and reuse it in the same account and mode. Removing a card from the SFRA wallet also attempts to remove it at MONEI. The wallet removal goes through even if MONEI is unavailable.

## Known gaps

- SFRA and Business Manager controllers, ISML templates, the PlaceOrder prepend, and transaction conflicts have only been exercised locally with stubs. Salesforce still needs to verify that its request API preserves non-ASCII callback bytes for signature checks and that emails sent by jobs use the order's locale.
- A FAILED order can still have a charge. A payment may arrive after an order with no recorded payment ID times out, or the post-authorization hook may reject an order after a saved-card charge. Check the critical logs from checkout and reconcile. An unverifiable callback for a failed order only logs a warning. For a late payment, refund it or recreate the order. For a post-authorization refusal, refund the charge.
- If PlaceOrder stops after authorization and leaves approval pending, reconcile can mark the order with `POST_AUTH_UNKNOWN` after 10 minutes. It logs the case at critical level for manual review when MONEI shows that funds are or were held.
- A buyer who returns after 30 minutes of session inactivity sees a neutral page without order details or a reopened basket. Reconcile continues processing the order. A link to the return page opened too early in the buyer's active checkout session can cancel a pending onsite payment and make the buyer retry.
- Actions taken in the MONEI dashboard sync when a non-CREATED order is opened in **MONEI → Orders**, or through reconcile for eligible CREATED and AUTHORIZED orders.
- The confirmation email is attempted once. A send failure is logged and requires manual follow-up.
- MONEI can deduplicate two equal refunds submitted within three seconds even if both operators see success and two order notes appear. With different amounts, one operator can see a failure even if the refund succeeded. Open the order in **MONEI → Orders** to see the refunded total from MONEI.
- **Filter Storefront Orders by Customer Session** blocks the fallback lookup for callbacks whose signatures cannot be verified. Changing the order ID prefix also breaks that lookup for existing orders. If one of these orders still has no MONEI payment ID after 60 minutes, reconcile fails it. It logs the case at critical level if a saved card was sent.
- The daily cleanup job removes deleted customers from MONEI when the site still has credentials for the account and mode in the mapping.
- Partial capture, zero-amount card setup, Composable/SCAPI, and SFRA versions below 7 are unsupported.
- Wallet coverage in the Node harness is limited to rendering Google Pay in Chromium. MB WAY and Multibanco have payment-request unit coverage because the harness test account has no processors for them.
