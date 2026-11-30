# Changelog

## 2.0.0-beta.1

Complete rewrite of the Salesforce B2C Commerce cartridge. This release reuses the `MONEI_CARD` and `MONEI_BIZUM` method IDs and the `MONEI` preference group. The import preserves the enabled state of both existing methods and repoints them to the new `MONEI` processor. The upgrade performs no data or settings migration. See [Upgrading from 1.x](README.md#upgrading-from-1x).

- Requires SFRA 7.x and Salesforce compatibility mode 22.7. Support for SFRA 5 and 6 has ended.
- Replaced `metadata_monei.zip` with the `metadata/` import directory and removed `Integration_guide.docx`.
- Replaced `MONEI_PAYMENTREQUEST` with `MONEI_WALLET`.

- Added hosted payments for card, Bizum, PayPal, Apple Pay / Google Pay, MB WAY, and Multibanco, plus onsite checkout for card, Bizum, PayPal, and wallets.
- Added signed callbacks, order reconciliation, and Business Manager tools for capture, cancellation, and refunds.
- Added MONEI customer linking, saved cards, and daily customer cleanup.
- Added Business Manager settings, manual keys, Apple Pay domain registration, and the cartridge code for Connect with MONEI. Connect is disabled in this release.

Status — beta, not run on SFCC. See the [README](README.md) for setup and known gaps.
