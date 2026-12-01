# MONEI Customers API: cross-platform contract (v10)

One behavior for the WooCommerce, Magento 2, PrestaShop and Sylius plugins, the
Saleor app, the commercetools connector and the Salesforce B2C Commerce (SFRA)
cartridge. Each plan copies this file without changes. A change to the contract
gets a new version number and is sent to all seven.

The sections up to "Sandbox results" are the shared rules; the PHP plugins and
Sylius follow them as written. Saleor, commercetools and Salesforce follow them
with the exceptions in their own sections at the end. Where a platform section
differs from a shared rule, the platform section wins for that platform only.

Docs: https://docs.monei.com/apis/rest/customers/
SDK: `monei/monei-php-sdk` 2.13.0 or later (Sylius: ^2.18), `$client->customers`.

## Changelog

- v10: no rule change for WooCommerce, Magento, PrestaShop and Sylius. Adds the Saleor, commercetools and Salesforce sections (merged from the three platform drafts of 2026-11-30). The SDK rules section is scoped to the PHP plugins. `metadata.platform` adds `saleor`, `commercetools` and `salesforce`. Notes a Medusa follow-up.
- v9: no rule change. Sylius is added: its scope (the payment method), mapping table, `metadata.platform` value, create re-check, triggers and known limits. Sylius has no saved cards and no subscriptions, so `deletePaymentMethod`, the card trigger and `deleteCustomer` step 0 do not apply to it.
- v8.2: no rule change. New "Known limits" section: multi-account stores (Magento multi-store, PrestaShop multishop, WordPress multisite with a MONEI account per store).
- v8.1: the delete hook reads the mappings, and the create re-check reads the delete marker, from the database, not from a cache loaded earlier in the request (WooCommerce review: `wp_delete_user` loads the user meta cache before `delete_user`; `get_option` can answer from a cached absence).
- v8: a mapping saved for a platform customer that is deleted meanwhile is cleaned up (Magento external review). New Errors row "Platform customer deleted during create", Mapping rule and test 14.
- v7: sandbox results (WooCommerce and Magento threads, 2026-11-06). New rule: `deleteCustomer` skips a customer whose active platform subscription charges a MONEI sequence (check e). The stale-customer match is HTTP 404 and message `Customer not found` (check c). The add-card payment carries `customerId` (check g). No phone filter (check h). Every method accepts `customerId` (check i). New test 13.
- v6.1: `deleteCustomer` step 1 logs a row with no match at error level (it said warning, against the Errors table). The re-read after a lost mapping race must bypass any cache.
- v6:
  - Log levels: a case that can leave a MONEI customer with PII and no mapping logs at **error** (the plugins drop warnings by default).
  - `forgetCustomerId` removes the mapping only while it still holds the stale ID.
  - Concurrent create: an empty re-read is a save failure, not a lost race.
  - `deletePaymentMethod` never removes the mapping.
  - "Never on renewals" means automatic renewal charges only.
  - Tests 3, 5, 6, 7, 9 and 10 are tightened.
  - Sandbox check c records create versus confirm; new check i (every payment method accepts `customerId`).
  - Sandbox results move to v7.
- v5:
  - A field is removed from a model with `offsetSet(…, null)`, not `offsetUnset`.
  - `deleteCustomer` matches each row on its own mode, never on the account ID alone, and needs a non-empty key.
  - Fail-open covers every `\Throwable`.
  - Delete error logs hold the MONEI customer ID, account ID and mode.
  - Tests 4, 5, 6 and 7 are tightened; new tests 11 and 12.
  - Sandbox check b is dropped; new checks f, g and h; checks c and the method for all checks are made precise.
  - Sandbox results move to v6.
- v4: concurrent create. When saving the mapping finds a stored ID, the new MONEI customer is deleted and the stored ID wins (no unmapped customer with PII). New test 10.
- v3: SDK rules (empty values are left out, a field is removed and never set to `null`, each extra client gets its own `Configuration`); new sandbox check e (does a delete break a renewal sequence).
- v2: a scope parameter is allowed; `deleteCustomer` deletes every mapping; phone fallback to the billing address; new sandbox check d; platform-specific flows apply only where the platform has them.
- v1: first version.

## Scope

In scope: link payments of logged-in buyers to a MONEI customer, and delete at
MONEI when a saved card or a buyer is deleted on the platform.

Out of scope: list saved methods from MONEI, `useDefaultPaymentMethod`,
attaching tokens saved before this change, MONEI Subscriptions, updating the
MONEI customer when the buyer edits their profile, a retry queue for failed
deletes.

The platform token store stays the source of truth (WC tokens, Magento Vault,
`monei2_customer_card`).

Sylius: the plugin saves no cards and has no subscriptions. Only the payment
link and the customer delete apply. `deletePaymentMethod`, the card-delete
trigger, `deleteCustomer` step 0 and tests 11 and 13 do not apply.

## SDK rules (PHP plugins, monei-php-sdk 2.13.0)

- The model setters throw `InvalidArgumentException` on `null` (`CreateCustomerRequest::setEmail/setName/setPhone/setMetadata`, `CreatePaymentRequest::setCustomerId`). Never pass `null` to a setter.
- To leave a field out: do not call its setter, or leave the array key out.
- To remove a field that is already set:
  - array payload: `unset( $payload['customerId'] )`;
  - model: `$request->offsetSet( 'customer_id', null )`. Do not use `offsetUnset`: the getter then reads a missing array key, and the serializer calls every getter, which gives a PHP warning that can corrupt an AJAX response. The serializer leaves out `null` values of non-nullable fields, and `offsetExists` returns false.
- `new MoneiClient( $key )` with no config writes the key into the shared static `Configuration::getDefaultConfiguration()`, and every client that uses it then sends that key. A plugin that builds a client for a key other than its main one must use `new MoneiClient( $key, new \Monei\Configuration() )`. The main client does not change.

## Service

One service per plugin, named `CustomerService`. Method names follow the
platform's case convention (WooCommerce: snake_case).

A platform where the MONEI account, mode and API key depend on a scope adds
one scope parameter to the methods (Magento: `storeId`). "Current account +
mode" then means the account and mode configured for that scope. Behavior does
not change.

Sylius: the scope is the Sylius payment method. Each MONEI payment method has
its own API key and account ID in its gateway config, or takes both from the
Connect with MONEI connection (one connection per install, with a test and a
live key). The mode comes from the key: `pk_test_`/`mk_test_` is `test`,
`pk_live_`/`mk_live_` is `live`. For `deleteCustomer`, the configured keys are
the keys of every MONEI payment method plus both keys of the Connect connection.

| Method | Behavior |
|---|---|
| `getOrCreateCustomerId(platformCustomerId, email, name, phone): ?string` | Returns the mapped ID for the current account + mode. With no mapping: create, store, return. Any `\Throwable`: log, return `null`. |
| `forgetCustomerId(platformCustomerId, staleCustomerId): void` | Removes the mapping for the current account + mode **only while it still holds `staleCustomerId`**. A newer ID that another request stored meanwhile is kept. |
| `deletePaymentMethod(platformCustomerId, paymentToken): void` | Current account + mode only. No mapping: no API call. Calls `deletePaymentMethod(customerId, paymentToken)`. It never removes the mapping, whatever the result. |
| `deleteCustomer(platformCustomerId): void` | **Every** mapping of the customer, for all accounts and modes. See below. |

`deleteCustomer`, for each mapping row of the customer:

0. If the platform customer has an active platform subscription that charges a MONEI sequence, make no API call for any row: **error** log with each row's MONEI customer ID, account ID and mode, keep the rows, and stop. A customer delete makes MONEI reject every later `recurring` charge on the customer's sequences (check e). "Active" means every status in which the platform will still charge a renewal; each plugin plan lists its statuses.
1. Take the mode from the row. The row matches when the account ID configured for that mode equals the row's account ID and the API key of that mode is not empty. Never find a mode by account ID alone: test and live often share one account ID. With no match: error log, keep the row, go to the next row.
2. Call `delete(moneiCustomerId)` with a client for that mode's key, built with its own `Configuration` (see SDK rules).
3. Success or 404: remove the row. 409 or other error: as in the Errors table.

It needs no current scope, so admin, REST and cron deletes work.

The delete hook reads the mappings from the database, never from a cache that the platform filled before the hook ran (WooCommerce: `wp_delete_user` loads the user meta cache first, so the hook calls `wp_cache_delete( $user_id, 'user_meta' )`). A mapping that a create saved in the meantime is only in the database.

Guests have no `platformCustomerId`. The caller does not call the service for a guest.

## Mapping

Key: (`platformCustomerId`, MONEI account ID, mode `test`|`live`) → MONEI customer ID.

- WooCommerce: user meta `_monei_customer_{accountId}_{mode}`.
- Magento: new table `monei_customer` (`customer_id`, `account_id`, `mode`, `monei_customer_id`), unique on the first three.
- PrestaShop: new table `monei2_customer`, same columns (`id_customer`, `account_id`, `mode`, `monei_customer_id`), unique on the first three.
- Sylius: new table `monei_customer` (`customer_id` = `sylius_customer.id`, `account_id`, `mode`, `monei_customer_id`), unique on the first three, created by a Doctrine migration.

If the MONEI account ID setting for the current scope is empty, the plugin does
not link: no create call, no `customerId`. It writes one debug log line.

Saving a new mapping must detect a mapping that another request stored first
(two first payments of the same buyer at the same time):

- Magento, PrestaShop, Sylius: insert; a unique-key conflict means another request won. Read the stored row with a fresh query that bypasses any repository or entity cache, which can still hold the empty result from the first read.
- WooCommerce: `add_user_meta( …, $unique = true )`, then `wp_cache_delete( $user_id, 'user_meta' )`, then read the key again with `get_user_meta( …, true )`. Clear the cache first: a failed unique add does not clear it, so the re-read would return this request's stale value. If the value read is not the new ID, another request won. Remove a duplicate row with the new ID if one was written (`delete_user_meta( $user_id, $key, $newId )`).

After a successful save, check that the platform customer is not being deleted. A delete that runs while the create waits for MONEI reads no mapping, so nothing else deletes the new customer, and its PII outlives the erasure.

- Magento, PrestaShop: after the insert commits, read with a fresh query whether the platform customer still exists. This needs no open transaction around the insert.
- Sylius: the same, with a fresh database query (not the Doctrine identity map). "Still exists" means the shop user of the buyer who paid still exists: Sylius deletes the shop user and keeps the customer row with its orders, and a later registration with the same email can give that customer row a new shop user. The delete hook calls MONEI after the delete commits.
- WooCommerce: `wp_delete_user` fires `delete_user` before it deletes the user meta and the user row, so the user still exists while the hook runs. The delete hooks write a marker (option `monei_customer_deleting_{user_id}`, not autoloaded) **before** they read the meta. After the insert, the create path reads the marker and the user row with direct SQL. `get_option()` can answer from a cached absence (`notoptions`) and miss the marker. A marker or a missing user means the delete is under way.

Either the delete hook reads the new row and deletes the customer, or the row was written after that read, so the re-check sees the marker or the missing customer. If both act, one side gets 404, which is handled.

When another request won, follow the "Concurrent create" row in the Errors table. When the save failed and nothing is stored (the re-read is empty, or the insert failed for a reason other than the unique key), follow the "Mapping save fails" row.

## Create request

`CreateCustomerRequest`:

- `email`, `name`: from the platform customer.
- `phone`: from the platform customer. If the customer has no phone field or it is empty, use the billing address of the current order or cart.
- Leave an empty value out of the request (see SDK rules). A buyer with no phone is still linked.
- `metadata`: `{"platform": "woocommerce"|"magento"|"prestashop"|"sylius"|"saleor"|"commercetools"|"salesforce", "platformCustomerId": "<id as string>"}`.

No other fields. Send the phone as the platform stores it: MONEI accepts local and E.164 formats and stores them as sent (check h).

## When a payment carries `customerId`

On every create-payment call where the platform customer is known. Each item applies only where the platform has that flow:

- checkout payments (all MONEI methods, classic and block/one-page checkout),
- logged-in express checkout,
- the zero-amount "add card" payment (check g: accepted, and the card is saved under the customer),
- the first payment of a subscription.

Sylius: every create-payment call (all MONEI methods, hosted and onsite) of an
order that was not created by a guest and whose customer has a shop user.

Never on: guest payments, automatic renewal and recurring charges (they already carry `sequenceId`). A buyer who pays a failed renewal order at checkout makes a normal buyer-present payment, so it carries `customerId`.

Every MONEI payment method the plugins offer accepts `customerId` (check i).

The payload keeps its current inline `customer` block (email, name, phone).

A payment with a `paymentToken` saved before the link also carries `customerId`: MONEI accepts it (check d). The token is not attached to the customer, so a later `deletePaymentMethod` for it gets 404 (debug log) and the token stays live at MONEI. Attaching old tokens is out of scope.

## Errors

All customer errors are logged with the prefix `[MONEI Customers]`. The shopper
never sees them, and they never stop a platform action: every customer code
path catches `\Throwable`, not only API errors.

Every delete error log line holds the MONEI customer ID, the account ID and the
mode, at the level in the table. A platform delete can remove the mapping row
right after the hook (WooCommerce `wp_delete_user` deletes all user meta), so
the log line can be the only record left to clean up by hand.

The plugins log only errors by default. So every case that can leave a MONEI
customer with PII and no mapping (or a mapping that is about to be lost) logs
at **error** level, never at warning.

| Case | Behavior |
|---|---|
| Create fails | Log error. The payment goes ahead without `customerId`. No retry. |
| Concurrent create (saving the mapping finds an ID stored by another request) | Delete the MONEI customer just created (best effort; **error** log with its ID on failure). Return the stored ID. |
| Mapping save fails (nothing stored) | Delete the MONEI customer just created (best effort; **error** log with its ID on failure). Return `null`: the payment goes ahead without `customerId`. |
| Platform customer deleted during create (the re-check after the mapping save) | Delete the new MONEI customer (best effort; **error** log with its ID on failure). Remove the new row. Return `null`: the payment goes ahead without `customerId`. |
| Create-payment fails because the customer no longer exists: `ApiException` with HTTP 404 **and** response body `message` exactly `Customer not found` (check c). Status alone is not enough. | `forgetCustomerId(…, staleId)`, remove `customerId` from the request (see SDK rules), retry the create-payment once. Never a second retry. Any other create-payment error is rethrown unchanged. |
| Delete returns 404 | Debug log. For `deleteCustomer`, remove the row. `deletePaymentMethod` keeps the mapping. |
| `deletePaymentMethod` returns 409 | Warning log. |
| `deletePaymentMethod`, other error | Error log. |
| `deleteCustomer` returns 409 or another error | **Error** log. Keep the row, and go on with the next row. |
| `deleteCustomer` for a customer with an active platform subscription that charges a MONEI sequence | **Error** log per row. Keep all rows, no API call. |
| `deleteCustomer` row with no matching configured key | **Error** log. Keep the row, and go on with the next row. |

## Known limits (accepted)

- A store setup where different scopes use different MONEI accounts:
  - `deletePaymentMethod` uses the current scope's account and mode. A card saved in scope A and deleted while browsing scope B gets 404 (debug log), and the card stays live at A's account. The platform token does not record its origin scope.
  - `deleteCustomer` can only match rows whose account has a key in the scope where the delete runs. Other rows are logged at error level with their MONEI customer ID.
- Neither case is fixed in v8: it needs credentials for every scope, or the scope stored with each token, for a rare setup. A plugin may raise it again with a real merchant case.
- Sylius: `deleteCustomer` can only match rows whose account and mode still have a key in a MONEI payment method or the Connect connection at delete time. A row of a payment method that was removed or moved to another account is logged at error level with its MONEI customer ID.

## Triggers

| Event | Call |
|---|---|
| Buyer deletes a saved MONEI card | `deletePaymentMethod` |
| Platform deletes the customer | `deleteCustomer` |
| GDPR erasure (Woo: `wp_privacy_personal_data_erasers`; PS: psgdpr `actionDeleteGDPRCustomer`; Magento: the customer delete) | `deleteCustomer` |
| Sylius: a shop user is removed (admin "Delete", API `DELETE /api/v2/admin/customers/{id}/user`), or a customer row is removed (it cascades to its shop user). Sylius core has no customer delete and no GDPR erasure. | `deleteCustomer` |

A card delete does not need a subscription check. A first payment with `sequence` stores two methods under the customer: the token (`sequence: false`) and a sequence method whose ID is the `sequenceId` (`sequence: true`). The platform token is the first one. Deleting it leaves `recurring` charges working (check e). A customer delete does break them, so `deleteCustomer` has step 0.

## Tests

Each plugin writes these unit tests, with a mocked SDK client. Each one names the bug it catches.

1. A guest payment sends no `customerId` and makes no create call. Bug: orphan customers for guests.
2. An existing mapping is reused with no create call. Bug: a new MONEI customer on every payment.
3. A create error that is an `\Error`, not an `\Exception`, gives a payload without `customerId`, and no mapping is stored. Bug: customer API outage blocks checkout, or an empty ID is stored and reused.
4. Test and live use the **same** account ID. A test-mode mapping is never returned in live mode. Bug: a key without the mode lets live payments send a test customer ID.
5. Delete 404 is logged at debug level: `deleteCustomer` removes the row, and `deletePaymentMethod` keeps the mapping. `deleteCustomer` with another error (for example 500) keeps the row and logs at error level with the MONEI customer ID, account ID and mode. Bug: old unlinked cards log errors or drop the mapping (then the next payment creates a second customer); an outage drops the mapping and leaves the customer at MONEI.
6. A stale customer causes exactly one retry, the second request has no `customerId`, and the mapping is cleared. If the mapping already holds a newer ID, it is kept. A failure of the retry is rethrown. An unrelated error with the **same** HTTP status is rethrown and not retried, and a payload without `customerId` is never retried. Bug: a buyer deleted in the dashboard can never pay again, a retry loop, a retry that throws on `setCustomerId(null)`, or a swallowed payment error.
7. Test and live use the **same** account ID. `deleteCustomer` with a test row and a live row calls delete twice, each with the key of the row's own mode, and removes both rows. A row whose account matches no configured key is kept. When the first row throws an `\Error`, the next row is still deleted. Bug: a live row deleted with the test key gets 404, the row is removed, and the live customer stays at MONEI; or one failing row stops the loop and the other customers are lost with the platform delete.
8. A buyer with no phone gets a create request with no `phone` key, and is linked. Bug: the SDK throws on a `null` phone, so those buyers are never linked.
9. Get the main client, then the client for the other mode, then the main client again. The main client still sends its own key, and the other client sends the other mode's key. Bug: the shared default `Configuration` sends later calls with the wrong key.
10. A concurrent create returns the stored ID, deletes the new MONEI customer, and keeps the winning row. A mapping save that stores nothing returns `null` and deletes the new MONEI customer. Bug: an unmapped MONEI customer with PII that erasure never reaches, a deleted winner row, or an empty `customerId` sent on payments.
11. `deletePaymentMethod` with no mapping makes no API call. Bug: every card delete of an unlinked buyer calls MONEI with an empty customer ID and logs an error.
12. An empty account ID gives no create call, no `customerId` and no stored mapping. Bug: a mapping stored under an empty account that no delete can resolve.
13. `deleteCustomer` for a customer with an active subscription that charges a MONEI sequence makes no delete call, keeps every row, and logs at error level with each MONEI customer ID. The same customer whose subscriptions are all cancelled or expired is deleted. Bug: deleting or erasing a subscriber kills their renewals at MONEI (the charge fails with E999).
14. The platform customer is deleted while the create waits for MONEI (the `create` mock runs the delete hook before it returns). The result is `null`, the new MONEI customer is deleted, and no mapping row is left. Bug: a MONEI customer with PII outlives the platform delete, with no mapping and no log.

## Sandbox results (v7)

Run on 2026-11-06 on MONEI test accounts with SDK 2.13.0: the WooCommerce thread (test card `4444444444444422`, Docker store) and the Magento thread (test card `4444444444444414`). Card payments were completed through the 3DS challenge simulator. The IDs below are test-mode IDs, so anyone can check them again.

- a. `CustomerPaymentMethod.id` is the same string as `payment.paymentToken` (Woo: payment `acd0a023…`, token `55a7ff48…`; Magento: payment `16c24176…`). `deletePaymentMethod(customerId, paymentToken)` succeeds and the list is then empty. A payment with that token then fails with 400 `Invalid payment method`. A second delete gives 404 `Payment method not found`. → Delete by the stored token; no lookup.
- b. Dropped in v5.
- c. A deleted or unknown `customerId` is rejected **at create**, with HTTP 404 and body `{"status":"NotFoundError","statusCode":404,"message":"Customer not found"}`. This happens with and without card data in the request. For comparison, an invalid `paymentToken` gives 400 `Invalid payment method`, and a `deletePaymentMethod` for an unknown token gives 404 `Payment method not found`. → The retry rule stands, and it matches on 404 plus the message. **Still open:** whether the retry works after a first request that carried a one-time monei.js or Apple/Google `paymentToken`. That needs a real checkout. If the token is consumed, the retry helps only the flows without a one-time token, which v6 already accepted.
- d. MONEI accepts `customerId` plus a token saved before the link (Woo: payment `6312032a…` SUCCEEDED; Magento: payment `4c22659d…` SUCCEEDED). The token is not attached to the customer. → No new rule. See "When a payment carries `customerId`".
- e. A first payment with `sequence` under a customer (`4f9a8920…`) lists two methods: the sequence method (`id` = `sequenceId`, `sequence: true`) and the token (`sequence: false`). After the token is deleted, `recurring` on the sequence still **succeeds** (`d9013196…`). After a **customer** delete, `recurring` on its sequence **fails** with `FAILED`, `E999`, "Service internal error" (`5bb2cbfc…`). → Rule: `deleteCustomer` step 0. The E999 is reported to MONEI as an API defect: the API should return a clear error instead.
- f. After a customer delete, a payment with one of its saved tokens fails with 400 `Invalid payment method`. → A customer delete revokes its tokens; no extra step.
- g. A zero-amount `transactionType: VERIF` payment with `customerId` and `generatePaymentToken` is accepted (status AUTHORIZED), and the card is listed under the customer. → The add-card payment carries `customerId`.
- h. `600 123 456`, `600123456` and `+34600123456` are all accepted and stored as sent. → No phone filter.
- i. Card, Bizum, PayPal, Apple Pay, Google Pay, MB WAY and Multibanco all accept `customerId` at create. MB WAY and Multibanco gave status FAILED with and without `customerId`, so `customerId` is not the cause. → No method is excluded.

## Saleor

### Customer mapping and payment

- Use the MONEI Node SDK. Use a separate client for each key. Saleor
  integration keys need `customers:read` for `customers.listPaymentMethods`
  and `customers:write` for customer and card changes.
- Get the account and mode from the MONEI configuration for the channel.
  Use a mapping key of (installation, Saleor user ID, MONEI account ID, mode).
  Store the mapping in DynamoDB as `INSTALLATION#<installationId>` /
  `CUSTOMER#<saleorUserId>#<accountId>#<mode>`. The row holds
  `moneiCustomerId` and the user's `dateJoined`.
- Compare the row's `dateJoined` with the user's `dateJoined` in the Saleor
  event. If the values differ, treat the row as absent for linking, listing,
  and payment with a saved card. Log the old MONEI customer ID at critical
  level for manual cleanup. Leave that customer at MONEI.
- Link the buyer in `TRANSACTION_INITIALIZE_SESSION` when `sourceObject.user`
  is set. For a guest, make no customer call. If the account ID is empty,
  write a debug log and omit `customerId`.
- Use the ID from a matching row. To create a customer, use the Saleor user's
  email, name, and phone. If the user's phone is empty, use the billing phone.
  Omit empty fields. Set `metadata.platform` to `saleor` and
  `metadata.platformCustomerId` to the Saleor user ID as a string.
- Insert the new row only if the key is absent (`attribute_not_exists`). To
  replace a row for a different `dateJoined`, write the new row only if the
  old `moneiCustomerId` is still in that row. If the write loses a race, read
  the row again with a strongly consistent read. If a row for this user won,
  delete the new MONEI customer and use the winning ID. If no row for this
  user was saved, delete the new MONEI customer and continue without
  `customerId`. Also do this if the mapping save fails. If cleanup fails,
  log an error with the new MONEI customer ID.
- After a save, use the app token to read the user through the Saleor API.
  Get the user ID and `dateJoined` from a fresh request. If the user is gone
  or has a different `dateJoined`, delete the new MONEI customer and remove
  the new mapping only if it still holds that customer ID. Continue without
  `customerId`. A delete that ran before the mapping was saved can miss
  that row. Log a cleanup error with the MONEI customer ID if cleanup fails.
- If a customer link fails, log an error and continue the payment without
  `customerId`. If payment create with `customerId` gives HTTP 404 and the
  response message is exactly `Customer not found`, remove the mapping only
  if it still holds that ID. Omit `customerId` from the payment request and
  retry once. A different error or a failed retry follows the usual payment
  error path.

### Saved cards

- Honor `saveCard` and `storedPaymentMethodId` only for card payments and
  only if `issuingPrincipal` is a Saleor `User` whose ID equals
  `sourceObject.user.id`. If the ownership check fails, log a warning and
  ignore both fields. To save a card, send `generatePaymentToken: true` with
  `customerId`.
- MONEI is the source of the saved card list. For
  `LIST_STORED_PAYMENT_METHODS`, read the mapping for the event user and
  channel. If it matches, call `customers.listPaymentMethods`. Include only
  cards with `sequence: false`. Use the lowercase hex SHA-256 of each MONEI
  token as the app's opaque ID. Return the ID with type `card`, name
  `<brand> •••• <last4>`, and `supportedPaymentFlows: [INTERACTIVE]`. Set
  `creditCardInfo` to the brand, last digits, expiration month, and expiration
  year. Keep the token on the server. If there is no matching row, return an
  empty list. If the list call fails, log an error and return an empty list.
- Saleor returns the opaque ID as `paymentMethodId`. For payment, the
  storefront sends this value in `storedPaymentMethodId`. Find the ID in
  the owner's list for the current channel. Send the matching MONEI token
  as `paymentToken` with `customerId`. If the ID is absent from the list,
  return `*_FAILURE` before payment create.
- For card delete, the storefront sends Saleor's `StoredPaymentMethod.id`
  to `storedPaymentMethodRequestDelete`. Saleor sends the app's opaque
  `paymentMethodId` in `STORED_PAYMENT_METHOD_DELETE_REQUESTED`. Find the
  ID in the event user's list for that channel. If the row or ID is
  absent, or the list call fails, return `FAILED_TO_DELETE` without a
  delete call. Otherwise, call
  `customers.deletePaymentMethod(customerId, paymentToken)`. Return
  `SUCCESSFULLY_DELETED` on success or HTTP 404. Log a 404 at debug level,
  a 409 at warning level, and other errors at error level. Return
  `FAILED_TO_DELETE` on a 409 or other error. Keep the mapping in all cases.

### Customer and account deletes

`CUSTOMER_DELETED` is the staff customer delete. `ACCOUNT_DELETED` is the
buyer's own account delete. Both events call `deleteCustomer`. The Saleor
app has no subscriptions. Step 0 does not apply.

1. Read all mapping rows for the user in this installation with a strongly
   consistent read. If the row's `dateJoined` differs from the event user's,
   log an error and keep the row. Do not delete the MONEI customer for that row.
2. For each matching row, find a key in this installation for the row's
   account and mode. If none exists, log an error and keep the row.
3. Call `customers.delete` with that key. On success or HTTP 404, remove the
   row only if it still holds the deleted ID. Log a 404 at debug level. On a
   409 or other error, log an error and keep the row. Continue with the next
   row. In each delete error log, include the MONEI customer ID, the account
   ID, and the mode.

### Tests for Saleor

Use an HTTP mock for MONEI and DynamoDB Local for the mapping. The numbers
match the PHP tests.

1. A guest payment sends no `customerId` and makes no customer create call.
   Bug: the app creates a customer for a guest and has no user to map it to.
2. A matching row supplies `customerId` with no customer create call.
   Bug: the app creates a second MONEI customer on the next payment.
3. A customer create throws a JavaScript error with no HTTP response. Payment
   create still runs without `customerId` and no row is saved.
   Bug: a customer API outage blocks checkout or stores an empty ID.
4. A test row and the live configuration have the same account ID. A live
   payment does not reuse the test row.
   Bug: the app sends a test customer ID with a live key.
5. A 404 from customer delete removes the row. A 404 from the card delete
   call returns `SUCCESSFULLY_DELETED` and keeps the row. Both log at debug
   level. A 500 from customer delete keeps the row and logs an error with
   the MONEI customer ID, account ID, and mode.
   Bug: card delete loses the customer link, or a failed customer delete
   leaves a MONEI customer with no mapping for cleanup.
6. Payment create with a stale customer ID retries once without
   `customerId`. The stale mapping is removed, and a newer mapping is kept
   if another request replaced it. A failed retry follows the usual payment
   error path. A 404 with a different message, or a request that has no
   `customerId`, does not retry.
   Bug: a dashboard delete blocks checkout, or the app retries an unrelated
   or final payment error.
7. Send `CUSTOMER_DELETED` with a test row and a live row for the same
   account. Each delete uses the key for its row's mode and removes the
   row on success. Keep a row with no matching key. A failure on one row
   does not stop the next delete.
   Bug: a delete with the wrong key gives 404 and the app loses the mapping
   to a customer that still exists, or one failure stops the other deletes.
8. With no phone on the user or billing address, the customer request
   omits `phone` and the payment carries `customerId`.
   Bug: an empty phone field makes MONEI reject the request.
9. Use the client test for key A, then B, then A. The three HTTP calls use
   their own keys in that order.
   Bug: the second client changes the credentials of the first client.
10. Two first payments race to save a mapping for one user. The request
    that loses the race deletes its new MONEI customer and uses the winner's
    ID. A save failure with no stored row deletes its new customer and
    sends no `customerId`.
    Bug: the app leaves a MONEI customer with no mapping, or deletes the
    customer that won the race.
11. A card delete event for a user with no matching row returns
    `FAILED_TO_DELETE`. It makes no MONEI list or delete call.
    Bug: the app calls MONEI with an empty customer ID.
12. An empty account ID gives no create call, no `customerId`, and no row.
    Bug: a later delete cannot find the key for a saved row.
13. Does not apply. The Saleor app has no subscriptions.
14. Delete the Saleor user while MONEI customer create waits for its
    response. The delete event reads no row. After the save, the Saleor API
    re-check sees that the user is gone. The app deletes the MONEI customer,
    removes the new row, and sends no `customerId`.
    Bug: a MONEI customer with personal data stays after the Saleor delete
    and the delete event missed it.

## commercetools

The commercetools connector uses these additions and platform exceptions.
It uses the Node SDK, one MONEI account and mode per deployment, and a Custom
Object mapping. A Connect event app erases MONEI customers after commercetools
deletes them. commercetools refuses to delete a customer with an active
Recurring Order, so step 0 needs no runtime check. The event app also deletes
the deleted customer's commercetools PaymentMethods, which survive the customer
delete.

### Scope

Use `commercetools` as the platform identifier. Link payments of logged-in
buyers and delete saved cards and customers at MONEI. The commercetools
`PaymentMethod` is the platform token store. The event app uses Pub/Sub
redelivery for the retry cases below.

### SDK rules (`@monei-js/node-sdk` 3.7.0)

- Omit empty fields. Never send `null`. On a stale-customer retry, leave `customerId` out of the TypeScript request object.
- Reuse one `Monei` client per API key in each app.
- With the merchant's own key, never set the SDK's `accountId` option or send `MONEI-Account-ID`. Use `MONEI_ACCOUNT_ID` for the mapping key.
- If an error body has no `statusCode`, copy the HTTP status into it before the SDK builds its `ApiException`. For an error with no body, read the HTTP status from the underlying response when available.

### Service

`CustomerService` uses camelCase TypeScript methods. A deployment has one
MONEI account, one mode and one key. The mode comes from the key prefix. The
methods take no scope parameter. A missing `MONEI_ACCOUNT_ID` fails startup.

| Method | commercetools behavior |
|---|---|
| `getOrCreateCustomerId(platformCustomerId, email, name, phone)` | Returns `Promise<string \| null>`. Catch every thrown error in the customer lookup and create path. Log it and let the payment go ahead without `customerId`. |
| `forgetCustomerId(platformCustomerId, staleCustomerId)` | Returns `Promise<void>`. Remove the current entry only while it holds `staleCustomerId`. |
| `deletePaymentMethod(platformCustomerId, paymentToken)` | Returns `Promise<void>`. If the current entry is missing, make no MONEI call. Otherwise call `customers.deletePaymentMethod(moneiCustomerId, paymentToken)`. Keep the mapping. |
| `deleteCustomer(platformCustomerId)` | Runs in the events app and returns `Promise<void>`. Use a fresh read of the Custom Object after the customer lookup returns 404. Apply the steps below. Let the event handler classify errors for acknowledgment or retry. |

For commercetools, `deleteCustomer` uses these steps:

0. No runtime check. commercetools refuses to delete a customer with an active Recurring Order (400 `ReferenceExists`, verified 2026-11-30), so a `CustomerDeleted` message never comes with active orders. If this ever changes, the rule is: log each active Recurring Order ID at error level and continue the delete (user decision, 2026-11-30).
1. Select the entry for the deployment's exact `<accountId>:<mode>`. Log each other entry at error level and keep it. If there is no matching entry, the delete is done.
2. Call `customers.delete(moneiCustomerId)` with the deployment's SDK client.
3. On success or MONEI 404, remove the matching entry. For other errors, use the Errors table below.

### Mapping

- Custom Object container `monei-customers`. The key is the commercetools customer ID. The value is `{"<accountId>:<mode>": "<moneiCustomerId>"}`.
- Save the first object with `POST /custom-objects` and `version: 0`: an atomic create-if-absent (verified 2026-11-30, one winner in 30 of 30 races). The loser gets 409 `ConcurrentModification` or 400 `DuplicateField`; both mean another request won. Read the stored object again and follow the Concurrent create row.
- If the object already exists, read it fresh. Add a missing account and mode entry with a version-conditional update. Keep other entries. On a write conflict, read the latest object before deciding whether to try the write again. A stored ID for the current entry wins. An empty re-read after a failed save follows the mapping-save failure rule.
- Remove an entry with a version check. Keep entries for other accounts or modes. Keep a replacement ID if it differs from the ID being removed.
- After saving a new entry, GET the commercetools Customer by ID. A 404 means the customer was deleted meanwhile. Delete the new MONEI customer and remove its entry. Return `null`. If the events app deleted the same MONEI customer first, its 404 counts as done.

### Create request

- Take `email` and `name` from the commercetools Customer.
- Take `phone` from the cart billing address. The Customer has no phone field.
- Set `metadata` to `{"platform": "commercetools", "platformCustomerId": "<commercetools customer id>"}`.

### When a payment carries `customerId`

Send the mapped `customerId` on logged-in cart payments for every method,
including the first payment of a Recurring Order. Omit it on guest payments
and on `payments.recurring` charges.

### Errors

Add these commercetools rows or exceptions. Use `[MONEI Customers]` for
customer error logs. In delete errors, log the MONEI customer ID, account ID
and mode when known.

| Case | commercetools behavior |
|---|---|
| Create or customer lookup throws any SDK or platform error | Log at error level. Return `null` and let checkout continue. |
| Platform customer re-check after save returns 404 | Delete the new MONEI customer and remove just its entry. Treat a MONEI 404 as done. Log any other MONEI cleanup error at error level with the new ID. Return `null`. |
| Platform customer re-check after save fails with another error | Log at error level. Keep the mapping and return `null`. |
| `payments.create` returns 404 with the exact MONEI message `Customer not found` and the request carried `customerId` | Use the normalized SDK status and message. Call `forgetCustomerId` with the stale ID. Retry once with the field omitted. Rethrow an unrelated 404 or any failure of the retry. |
| Events app finds the Customer still exists | Log at error level and ack. Make no MONEI delete call. |
| Events app: after the MONEI delete | Delete the deleted customer's commercetools PaymentMethods of this payment interface and `<accountId>:<mode>` interface account. They survive the customer delete, and their MONEI tokens are revoked. |
| Events app gets a 5xx, timeout, 401, 403 or 429 from MONEI or commercetools | Keep the entry. Respond 500 to Pub/Sub for redelivery. |
| Events app gets a 409 or another 4xx outside the retry and expected 404 cases | Log at error level, keep the entry and ack. |
| Events app sees an entry for another account or mode | Log at error level with its MONEI customer ID, account ID and mode. Keep the entry. Never use the current key for it. |

### Known limits (accepted)

`deleteCustomer` can reach only entries for the account and mode of the
current deployment. A merchant who changes the MONEI account or mode between
deployments leaves entries that the new deployment cannot delete. The event
app keeps those entries and logs them at error level.

### Triggers

| Event | commercetools call |
|---|---|
| Buyer deletes a stored payment method | Delete the commercetools `PaymentMethod` first. Then call `deletePaymentMethod` with the stored token. Apply the shared MONEI error rules. |
| A Connect event app receives a `CustomerDeleted` Message | GET the commercetools Customer by ID. Call `deleteCustomer` only on 404. |

The `CustomerDeleted` Message arrives after commercetools deletes the
Customer. Delivery is at least once and unordered. It can take minutes.
There is no separate commercetools GDPR eraser.

Once recurring payments are enabled, check for active Recurring Orders that
use the stored payment method before deleting it in commercetools. Refuse
the card delete if an active order needs that `PaymentMethod` to charge.

#### Events app

- Decode the Pub/Sub push's base64 `message.data`. Ack invalid base64 or JSON with an error log. Ack other Message types.
- Check for a commercetools Customer 404 before any delete. Ack if the Customer exists. Use the Errors table for a failed lookup.
- Ack a completed delete or an absent mapping. On MONEI 404, log at debug level, remove the matching entry and ack. A replay after the entry is gone makes no MONEI call.

### Tests (TypeScript, Vitest)

Mock the SDK and commercetools API calls. Keep the v9 test IDs where they
apply. Drop tests 7 and 9 because each deployment has one key.

| v9 test | commercetools assertion | Bug it catches |
|---|---|---|
| 1 | A guest payment omits `customerId` and makes no customer create call. | Checkout creates orphan MONEI customers for guests. |
| 2 | A logged-in payment reuses the stored ID without calling `customers.create`. | Each payment creates another MONEI customer. |
| 3 | `customers.create` throws a plain SDK `Error` outside `ApiException`. The payment omits `customerId` and stores no mapping. | An exception handler that only handles API errors blocks checkout on a network failure. |
| 4 | The Custom Object holds only `<accountId>:test`. A deployment with the live key of the same account ID calls `customers.create`, adds `<accountId>:live`, sends the new ID, and keeps the test entry. | A mapping key without the mode makes a live payment send the test customer ID after the merchant switches keys. |
| 5 | The card route deletes the CT `PaymentMethod` before calling MONEI. MONEI 404 logs at debug level and keeps the CT delete and the customer mapping. The event-app cases below cover customer delete 404 and failure. | An absent MONEI token blocks the local card delete or clears the customer's mapping. |
| 6 | Match a stale ID on HTTP 404 and the exact message. Clear that ID and retry once with `customerId` absent. Keep a newer mapped ID. Propagate an unrelated 404 and a failure of the retry. A request without `customerId` gets no retry. | Stale IDs block payments or clear newer links. A broad match or unbounded retry repeats payment creates. |
| 8 | With no cart billing phone, the create request omits `phone` and links the buyer. | A payload includes an empty phone for buyers who supply none. |
| 10 | Simulate two first payments that save the same mapping. The loser deletes only its new MONEI customer and returns the stored ID. If the save fails and the fresh read has no mapping, it deletes the new customer and returns `null`. | A failed or losing write leaves an unmapped MONEI customer with personal data or overwrites the winner. |
| 11 | A stored payment method delete with no current customer mapping makes no MONEI call. | A card delete for an unlinked buyer calls MONEI with an empty customer ID. |
| 12 | Startup fails when `MONEI_ACCOUNT_ID` is missing. | A deployment writes mappings under an empty account ID. |
| 14 | Remove the Customer while `customers.create` is pending and deliver the event before the mapping exists. The post-save GET returns 404. The new MONEI customer and its entry are removed and the service returns `null`. | A delete event that came before the mapping save misses the new MONEI customer. |

Additional Node SDK and event-app tests:

- After a `CustomerDeleted` delete, the customer's PaymentMethods of this interface and account are deleted, and others are kept. Bug: dead saved cards stay listed, or another connector's cards are deleted. (Test 13 keeps its shared meaning, subscriptions, and does not apply.)
- A MONEI error body without `statusCode` retains its HTTP status. Bug: an auth or server error loses its retry classification.
- Deliver `CustomerDeleted` while the Customer GET returns 200. The app acks with an error log and makes no delete call. Bug: a Message alone erases a customer who still exists.
- Parameterize 5xx, timeout, 401, 403 and 429 from the Customer GET and from `customers.delete`. The app returns 500 and keeps the mapping. For failed GETs, it makes no MONEI call. Bug: the app acks a retryable failure or deletes without proof that the Customer is gone.
- A MONEI 409 or another terminal 4xx acks, keeps the entry and logs at error level. Bug: an entry is lost on a refused MONEI delete or Pub/Sub redelivers a terminal error.
- With a matching entry and entries for another account and another mode, delete only the matching customer and entry. Log the other entries at error level. Bug: the deployment uses its key to delete a foreign entry or discards its mapping.
- MONEI returns 404 on a delete with a matching entry. Log at debug level, remove the entry and ack. Replay the Message and ack without another MONEI call. Bug: an already deleted MONEI customer leaves a stale mapping or triggers another delete on replay.
- Ack invalid push data with an error log. Ack another Message type without a delete. Bug: bad input redelivers or an unrelated Message triggers erasure.

## Salesforce

The Salesforce B2C Commerce (SFRA) cartridge uses these additions and platform
exceptions. The SDK rules for PHP do not apply: the cartridge calls the MONEI
REST API through `dw.svc` with the selected key, and "catch `\Throwable`" means
it catches every exception.

### Platform choices

- Scope and client: the SFCC site supplies the account ID and API key for each mode.
- Mapping: a site-scoped `MoneiCustomer` custom object with key `<customerNo>_<accountId>_<mode>` and fields `customerNo`, `accountId`, `mode`, `moneiCustomerId`.
- Saving a mapping: create and commit the custom object in one `Transaction.wrap`. On any exception from the transaction, read the key again with `CustomObjectMgr.getCustomObject`. A different stored ID won the race. An empty re-read is a mapping save failure.
- Create re-check: after the transaction commits, use `CustomerMgr.getCustomerByCustomerNumber` to check that the customer still has a profile.
- Platform token store: the SFRA wallet. Each wallet entry records the account, mode and MONEI customer ID (`moneiCustomerId`) that own its token. A card is saved only when the MONEI payment returns a customer ID.
- Delete trigger: the daily site-scoped `MONEI-CustomerCleanup` job. It finds a mapping whose customer no longer has a profile and runs `deleteCustomer` for that customer number, with the site's credentials for each row's mode (step-1 match). It runs in the job's site context.
- Subscriptions: none. `deleteCustomer` step 0 and test 13 do not apply.
- Add card: buyers save cards during checkout. There is no standalone zero-amount add-card payment.

### Service

The `customers` service takes `getOrCreateCustomerId(profile, order)`. For a
wallet delete, `deletePaymentMethod(entry)` uses the customer ID, account, mode
and token stored on the wallet entry. It reads no mapping and never changes
one. An entry without a customer ID makes no API call. It calls MONEI only when
the site's key for that mode belongs to the entry's account. A missing matching
key is logged at error level. The local wallet entry is removed whatever the
remote result.

Why the entry stores its owner: the wallet belongs to the SFCC customer list,
and several sites can share one list, while mappings are site-scoped. A card
saved on site A and deleted on site B must be revoked under site A's MONEI
customer, which site B's mapping does not hold.

### Payments and retry

- Every checkout payment of a logged-in buyer with a profile carries `customerId`: hosted, onsite and saved-card payments.
- A saved-card payment sends the wallet entry's own `moneiCustomerId` with its token, not the current site's mapping. Checkout offers only entries whose account and mode match the current site's credentials and that carry a customer ID. So the ID always belongs to the same shopper on the same MONEI account and mode.
- The stale-customer retry also removes `generatePaymentToken`, because a new token needs a customer to own it. When the stale ID came from a saved card, the retry also removes `paymentToken` and clears the order's card selection (the wallet entry stays), because deleting a customer invalidates its cards. `forgetCustomerId` removes the site's mapping only while it holds that stale ID. A failure of the retry goes through the normal checkout error path.

### Known limits

- Mappings are site-scoped. Cleanup runs on each site and keeps rows without matching site credentials for the row's account and mode.
- Wallet entries record their owner's customer ID, account and mode, so neither a mode switch nor another site sharing the customer list prevents a remote card delete. The delete still needs the current site's key for the entry's account and mode.
- A wallet entry whose MONEI customer was deleted at MONEI stays in the wallet, and checkout still offers it. Each payment with it gives one retry without the card. The entry goes away only when the buyer deletes it.

### Tests

Test 9 applies at the REST client boundary. In test 6, the retry also omits
`generatePaymentToken`. In test 14, the create mock removes the profile. A
cleanup job test keeps mappings for profiles that still exist and confirms that
a missing profile triggers the delete. Saved-card tests:
- with another MONEI customer mapped on the current site, checkout sends the card's own customer ID with its token, and `DeletePayment` revokes the card under that ID with the card's mode key, removing the entry even on HTTP 500;
- a stale card owner (404 `Customer not found`) gives one retry without `customerId` and `paymentToken`, clears the order's card selection, and keeps the site's different mapping;
- a payment with no customer ID saves no card.

## Follow-up outside this contract

Medusa (`medusa-payment-monei`) checks stale customers with `customers.get`
before it creates the payment; a 404 there gives a create without `customerId`.
Aligning Medusa with the create-payment 404 retry is follow-up work.
