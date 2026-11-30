# MONEI Salesforce harness

The harness runs the cartridge's server code against the MONEI test API with the in-memory `dw` runtime. On Linux, Docker host networking lets the cloudflared container forward callbacks to the local harness.

1. Copy `e2e/.env.example` to `e2e/.env` and set `MONEI_TEST_API_KEY` to a `pk_test_` key for an account with card, Bizum and PayPal. You can also supply the key through the environment.
2. From the repository root, run `pnpm e2e:start`. It builds the cartridge, checks the test account and starts the harness and a Cloudflare quick tunnel. The harness listens on `127.0.0.1:9082` by default. Set `MONEI_E2E_PORT` if that port is in use.
3. Run `pnpm e2e`. The smoke tests only use HTTP requests. Browser specs require `pnpm exec playwright install chromium`.
4. Run `pnpm e2e:stop` to stop the harness and the tunnel.

Playwright writes its HTML report to `e2e/playwright-report/`. Startup writes the tunnel URL, local harness URL and private control token to `e2e/.generated/`. Control requests use `Authorization: Bearer <token>`.
