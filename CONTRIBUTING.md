# Contributing

Use the Node version in `.nvmrc` and the pnpm version in `package.json`. Run the following from the repository root.

```sh
pnpm install
pnpm lint
pnpm test
pnpm build
```

Cartridge server scripts use CommonJS and SFCC compatibility mode 22.7. Unit tests run with the in-memory `dw` modules and SFRA stubs in `test/`. Keep SFRA source out of the repository except for the three payment-option template overrides listed in the [README](README.md#installation).

Server script lint rejects async functions and requires a binding in each `catch` clause. The version in `int_monei/cartridge/scripts/monei/version.js` must match the root `package.json`. New message keys need an `_es` translation and, in `int_monei_sfra`, an `_pt` translation.

Webpack builds storefront JavaScript and Sass into `cartridges/int_monei_sfra/cartridge/static/default/`.

## Harness tests

Copy `e2e/.env.example` to `e2e/.env`. Set `MONEI_TEST_API_KEY` to a `pk_test_` key for an account with card, Bizum, and PayPal. Set `MONEI_TEST_ACCOUNT_ID` if you want to check the account explicitly. Keep `e2e/.env` and `e2e/.generated/` out of Git.

The harness gives Bizum orders a Spanish billing address. Without one, MONEI locates the buyer by IP address and hides Bizum outside Spain, Andorra and Ireland, for example on GitHub's US runners.

The tunnel uses Linux Docker host networking. With Docker running, install Playwright's Chromium and start the harness.

```sh
pnpm exec playwright install chromium
pnpm e2e:start
pnpm e2e
pnpm e2e:stop
```

Run `pnpm e2e:stop` even if tests fail. The harness uses the MONEI test API and a Cloudflare quick tunnel for callbacks. See the [harness instructions](e2e/README.md) for details.

GitHub Actions runs the harness only on release pull requests: a branch of this repository with a name that starts with `release`, for example `release-2.0.0`. Prepare every release on such a branch, and create the tag after the merge. To run the harness on another branch, start the **Harness E2E** workflow by hand. It requires the `MONEI_TEST_API_KEY` repository secret.
