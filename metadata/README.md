# Import MONEI metadata

1. Copy the import files and rename `sites/RefArch/` to match your site's ID. If the archive includes `jobs.xml`, change each `<context site-id="RefArch">` to the same site ID.
2. Import the system object extensions and custom object definitions in `meta/`, then `services.xml`.
3. Import the site's `payment-processors.xml` before `payment-methods.xml` so the payment methods can reference the MONEI processor. Import `jobs.xml` after the MONEI cartridges are deployed and active on the site.

For a single import, preserve the archive layout and upload the ZIP under **Administration → Site Development → Site Import & Export** in Business Manager. Include the XML files and directories and leave this README out of the archive.

The methods start disabled on a fresh site. A 1.x site retains the existing enabled state for `MONEI_CARD` and `MONEI_BIZUM`. Set the MONEI credentials in Business Manager and review the enabled methods under **Merchant Tools → Ordering → Payment Methods**. For Connect development, set `CONNECT_ENABLED` to `true` in `int_monei/cartridge/scripts/monei/config.js` and set the URL of `monei.oauth.credential` in Business Manager.
