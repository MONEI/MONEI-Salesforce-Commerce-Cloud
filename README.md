# MONEI for Salesforce B2C Commerce

**Status — beta, not run on SFCC.** The Node harness exercises the core cartridge against the MONEI test API. Storefront and Business Manager verification is tracked in the [SFRA end-to-end plan](docs/plans/20261130-salesforce-monei-v2-sfra-e2e.md).

## Requirements

- SFRA 7.x and Salesforce compatibility mode 22.7.
- A MONEI account with the payment methods you want to offer.
- A public HTTPS storefront URL that accepts POSTs to `Monei-Notify` without a redirect.

## Upgrading from 1.x

1. Remove the 1.x cartridge from the storefront path and deploy 2.x in a clean code version. The installation below adds the new `int_monei_sfra` under the same cartridge name.
2. Remove the legacy `MONEI_PAYMENTREQUEST` payment method and the `MONEI_CARD`, `MONEI_BIZUM`, and `MONEI_PAYMENTREQUEST` payment processors. Remove the `int_monei.http.rest` service and its `Monei_Credentials` credential.
3. Remove these 1.x site preference attributes, including the one holding the legacy API key: `MONEI_API_Account_ID`, `MONEI_API_Key`, `MONEI_API_Type_Page`, `MONEI_Applepay_Verification`, `MONEI_Card_Styles`, and `MONEI_Plugin_Url`.
4. Follow the installation and payment setup below. The import reuses the `MONEI` preference group and repoints `MONEI_CARD` and `MONEI_BIZUM` to the new processor. Check both methods' enabled state in Business Manager because the import preserves it on existing sites. Configure new credentials and settings. The upgrade performs no data or settings migration.

## Installation

1. Install the dependencies with `pnpm install`, then build the storefront assets with `pnpm build`. See [Contributing](CONTRIBUTING.md) for the Node and pnpm versions.
2. Upload `int_monei`, `int_monei_sfra`, and `bm_monei` and activate the code version. Set the site cartridge path to `int_monei_sfra:int_monei:app_storefront_base` and the Business Manager path to `bm_monei:int_monei`.
3. In a copy of `metadata/`, rename `sites/RefArch` to match your site ID and update both `site-id` values in `jobs.xml`. Import the copy in Business Manager. See the [metadata import instructions](metadata/README.md).
4. Grant the Business Manager role access to MONEI Settings and Orders for the site. The import schedules `MONEI-Reconcile` every 15 minutes and `MONEI-CustomerCleanup` daily at 03:00 UTC. Each job specifies one site context. For a multi-site deployment, configure a copy of each job with a unique job ID and the correct site context for each additional site.
5. If your storefront customizes checkout, merge the changes from `paymentOptionsTabs.isml`, `paymentOptionsContent.isml`, and `paymentOptionsSummary.isml` under `checkout/billing/paymentOptions/` into your templates.

The cartridge appends to `Checkout-Begin` and `PaymentInstruments-DeletePayment`. It prepends to `CheckoutServices-PlaceOrder`, `PaymentInstruments-AddPayment`, `PaymentInstruments-SavePayment`, and `RedirectURL-Start`. A higher-priority cartridge using `server.replace()` on any of these routes can bypass the MONEI hooks. Preserve the MONEI route logic when combining extensions.

## Payment setup

In Business Manager, open **MONEI → Settings**. Select test or live mode and enter the matching manual API key (`pk_test_` or `pk_live_`). Settings verifies each new key and saves the account ID returned by MONEI. Customer linking and saved cards require that account ID. Keep the credentials for both modes while you still have orders to settle in either mode.

**Connect with MONEI** is disabled in this beta. Once enabled in a release, it can provision keys and signing secrets in Business Manager. Connect needs Business Manager on its Salesforce hostname (`*.demandware.net`, or `*.dx.commercecloud.salesforce.com` for a sandbox). On a custom hostname, enter manual keys. Disconnect clears the connected credentials from Salesforce. To revoke those keys at MONEI, use the MONEI dashboard.

Give each store or staging copy on the same MONEI account a distinct order ID prefix. Use up to 20 letters, digits, underscores, or hyphens. The prefix and Salesforce order number together must fit within 40 characters. Wait until all open orders have settled before changing the prefix.

Enable the methods you offer under **Merchant Tools → Ordering → Payment Methods**. All six can use MONEI's hosted checkout. Select card, Bizum, PayPal, or Apple Pay / Google Pay in the onsite settings to show their monei.js components on your storefront. MB WAY and Multibanco use hosted checkout.

MONEI offers Bizum only to buyers in Spain, Andorra and Ireland. It uses the order's billing country, or the buyer's IP address when the order has no billing country. A buyer outside those countries does not see the Bizum button.

Choose `SALE` to capture immediately or `AUTH` to authorize card, PayPal, and wallet payments for later capture. Bizum, MB WAY, and Multibanco always use `SALE`. MONEI payments require a positive amount in a currency with two decimal places.

Save **MONEI → Settings** again after enabling `MONEI_WALLET`. Saving with that method active registers the site's primary HTTPS host for Apple Pay in the selected mode. Register any additional storefront domains with MONEI. Each domain must serve `/.well-known/apple-developer-merchantid-domain-association` over HTTPS. The cartridge serves the association file through `RedirectURL`. A registration warning leaves your settings saved.

## Orders, capture, and refunds

Salesforce uses the payment status it fetches from MONEI when the buyer returns, when `Monei-Notify` receives a callback, and when `MONEI-Reconcile` runs. The callback checks the signature and fetches the payment. If the signature cannot be verified, it can update only an eligible CREATED order after the MONEI API confirms the payment matches the order. Reconcile scans orders created in the last 35 days. It checks CREATED orders and placed orders awaiting capture, including those past the nominal authorization window so it can record delayed expiry or capture.

In **MONEI → Orders**, search by Salesforce order number to view the payment, capture or cancel an authorization, or issue a full or partial refund up to the remaining refundable amount. An AUTH order is placed as unpaid and is marked paid after capture. Jobs can call `capture`, `cancel`, and `refund` in `int_monei/cartridge/scripts/monei/operations.js`. The script API takes the refund amount in minor units.

Cancelling the Salesforce order in Business Manager leaves the MONEI hold open. Use **Cancel** in **MONEI → Orders** to release it. For an order still in CREATED with a placement error, use the MONEI dashboard. An unreleased card hold expires after seven days.

Critical alerts use the custom log prefix and category `monei` at level `FATAL`. Set up a Business Manager log notification for that prefix and level to receive payment and order alerts.

## Customers and saved cards

Signed-in shoppers are linked to a MONEI customer for the current site, account, and mode. Cards saved at checkout carry their own MONEI customer ID. Sites that share a customer list and use the same MONEI account and mode can reuse and revoke those cards through the ID on each card. Revocation requires credentials for the card’s account and mode. SFRA removes the wallet entry even if remote revocation fails.

When `CREDIT_CARD` is inactive and `MONEI_CARD` is active, the native add-card and save-card routes return 404. Shoppers save MONEI cards during checkout.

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
- Selecting an initial MONEI tab and showing the payment method name in the SFRA checkout summary still require the storefront sandbox run.

## License and API documentation

See the [MIT license](LICENSE) and [MONEI API documentation](https://docs.monei.com).
