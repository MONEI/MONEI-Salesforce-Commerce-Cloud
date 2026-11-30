# Contributing

Use the Node version in `.nvmrc` and the pnpm version in `package.json`. Install dependencies with `pnpm install`, then run `pnpm lint`, `pnpm test` and `pnpm build`.

Cartridge server scripts use CommonJS and SFCC compatibility mode 22.7. Unit tests run with the in-memory `dw` modules and SFRA stubs in `test/`. Keep SFRA source out of the repository except for the three payment-option template overrides listed in the [implementation plan](docs/plans/20261130-salesforce-monei-v2.md).

Webpack builds storefront JavaScript and Sass into `cartridges/int_monei_sfra/cartridge/static/default/`.
