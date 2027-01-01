# Changelog

## [2.8.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v2.7.0...paubox-cli-v2.8.0) (2027-01-01)


### Features

* **forms:** submit to forms that require hCaptcha with the saved key ([#92](https://github.com/Paubox/paubox-cli/issues/92)) ([25b5ab9](https://github.com/Paubox/paubox-cli/commit/25b5ab9e82c68e80b7f227440c6078735ae1c449))

## [2.7.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v2.6.1...paubox-cli-v2.7.0) (2026-12-31)


### Features

* **forms:** forms analytics, and completion rate in forms stats ([#90](https://github.com/Paubox/paubox-cli/issues/90)) ([e04ab9b](https://github.com/Paubox/paubox-cli/commit/e04ab9b2184683cfb792e29fbe42492ab2118958))

## [2.6.1](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v2.6.0...paubox-cli-v2.6.1) (2026-12-17)


### Bug Fixes

* **receiving:** mailboxes take no password ([#87](https://github.com/Paubox/paubox-cli/issues/87)) ([ad9f4af](https://github.com/Paubox/paubox-cli/commit/ad9f4af0f209c5fd7fc043776d28c7cac624c9d2))

## [2.6.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v2.5.1...paubox-cli-v2.6.0) (2026-12-15)


### Features

* Marketing commands on the Email API (contacts, segments, broadcasts, automations, templates, suppressions) ([#85](https://github.com/Paubox/paubox-cli/issues/85)) ([d032223](https://github.com/Paubox/paubox-cli/commit/d032223e0cb990cac4720650089c149512bb7943))

## [2.5.1](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v2.5.0...paubox-cli-v2.5.1) (2026-12-10)


### Bug Fixes

* key paubox.toml templates by id, and fix forms access on pull ([#82](https://github.com/Paubox/paubox-cli/issues/82)) ([eb3c16f](https://github.com/Paubox/paubox-cli/commit/eb3c16f7932b065f521f73f0e8df2f0727072368))

## [2.5.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v2.4.0...paubox-cli-v2.5.0) (2026-12-10)


### Features

* paubox.toml with config pull, diff and push ([#80](https://github.com/Paubox/paubox-cli/issues/80)) ([71952a2](https://github.com/Paubox/paubox-cli/commit/71952a28d4a2a82203310842be3f76fc85d182f3))

## [2.4.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v2.3.0...paubox-cli-v2.4.0) (2026-12-10)


### Features

* add `paubox feedback` command ([#71](https://github.com/Paubox/paubox-cli/issues/71)) ([b713abc](https://github.com/Paubox/paubox-cli/commit/b713abc1526e40db2a139274fe6238f723fc8aee))

## [2.3.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v2.2.0...paubox-cli-v2.3.0) (2026-12-10)


### Features

* idempotent sends with --idempotency-key and --external-id ([#70](https://github.com/Paubox/paubox-cli/issues/70)) ([11d9010](https://github.com/Paubox/paubox-cli/commit/11d901032c896a8adae78db90f5f0e9371729927))

## [2.2.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v2.1.1...paubox-cli-v2.2.0) (2026-12-09)


### Features

* manage sending domains with paubox domains ([#73](https://github.com/Paubox/paubox-cli/issues/73)) ([d5ad049](https://github.com/Paubox/paubox-cli/commit/d5ad049653a1283d729b50f9d42324e6308de64b))

## [2.1.1](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v2.1.0...paubox-cli-v2.1.1) (2026-11-24)


### Bug Fixes

* work on machines with no keychain ([#67](https://github.com/Paubox/paubox-cli/issues/67)) ([9fb7c15](https://github.com/Paubox/paubox-cli/commit/9fb7c153666eaac47eaffe2d7b32ae2d5b42f932))

## [2.1.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v2.0.0...paubox-cli-v2.1.0) (2026-11-13)


### Features

* clear, actionable error messages and client identification ([#62](https://github.com/Paubox/paubox-cli/issues/62)) ([cd60d7b](https://github.com/Paubox/paubox-cli/commit/cd60d7b62d3af625b27f8533431e74fec0d60720))


### Bug Fixes

* scale the default timeout to the request body so large sends are not cut off ([#64](https://github.com/Paubox/paubox-cli/issues/64)) ([68dd267](https://github.com/Paubox/paubox-cli/commit/68dd26751a3b6dd77abbed564d7b075ef79f7eda))

## [2.0.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v1.4.0...paubox-cli-v2.0.0) (2026-10-14)


### ⚠ BREAKING CHANGES

* merge the two webhook commands into `paubox webhooks` ([#60](https://github.com/Paubox/paubox-cli/issues/60))

### Features

* merge the two webhook commands into `paubox webhooks` ([#60](https://github.com/Paubox/paubox-cli/issues/60)) ([5ca6268](https://github.com/Paubox/paubox-cli/commit/5ca6268b2105d64304de61153ae48a852012af9b))

## [1.4.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v1.3.1...paubox-cli-v1.4.0) (2026-10-02)


### Features

* **forms:** manage Forms webhook subscriptions ([#58](https://github.com/Paubox/paubox-cli/issues/58)) ([bdbdb3d](https://github.com/Paubox/paubox-cli/commit/bdbdb3d83737efab1282d1810dd88c1bf74ddbfd))

## [1.3.1](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v1.3.0...paubox-cli-v1.3.1) (2026-10-02)


### Bug Fixes

* **receiving:** identify received emails and attachments by Paubox UUID ([#55](https://github.com/Paubox/paubox-cli/issues/55)) ([dfc01fb](https://github.com/Paubox/paubox-cli/commit/dfc01fbdb4a3ab8f3f3f9291592adaddfce48219))

## [1.3.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v1.2.0...paubox-cli-v1.3.0) (2026-09-17)


### Features

* webhook endpoint management commands ([#53](https://github.com/Paubox/paubox-cli/issues/53)) ([7e32426](https://github.com/Paubox/paubox-cli/commit/7e3242641e9bda914321a0764585f0c58e2e9263))

## [1.2.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v1.1.0...paubox-cli-v1.2.0) (2026-09-16)


### Features

* add receiving (inbound email) commands ([#51](https://github.com/Paubox/paubox-cli/issues/51)) ([fc71400](https://github.com/Paubox/paubox-cli/commit/fc714009d684512a61a24e50286326411c28f2f2))

## [1.1.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v1.0.1...paubox-cli-v1.1.0) (2026-09-09)


### Features

* add scheduled send support ([#48](https://github.com/Paubox/paubox-cli/issues/48)) ([a3ae557](https://github.com/Paubox/paubox-cli/commit/a3ae557e9bcffe2b65f7c42c7b0ae33538432504))

## [1.0.1](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v1.0.0...paubox-cli-v1.0.1) (2026-08-25)


### Bug Fixes

* target the /v1/email Email API base ([#45](https://github.com/Paubox/paubox-cli/issues/45)) ([49d78e1](https://github.com/Paubox/paubox-cli/commit/49d78e15efb0017d503913102c16248c366bf766))

## [1.0.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v0.4.0...paubox-cli-v1.0.0) (2026-08-19)

First stable release. `paubox-cli` now has a declared public API and follows [Semantic Versioning](https://semver.org) against it — see [Versioning and stability](https://github.com/Paubox/paubox-cli#versioning-and-stability) for what the version number does and does not cover. Versions 0.1.0 through 0.4.0 were initial development releases and carried no stability guarantee.


### ⚠ BREAKING CHANGES

The authentication changes below landed in [#38](https://github.com/Paubox/paubox-cli/issues/38) but were never released, so they take effect for anyone upgrading from 0.4.0 or earlier.

* **auth:** API authentication no longer uses a username. `paubox auth login` prompts for an API key only — scripts that drive it with piped stdin need their input updated.
* **auth:** The Email API base URL moved from `https://api.paubox.net/v1/{username}` to `https://api.paubox.com/v1`.
* `apiUsername` was removed from the `PauboxCredentials` type, and the `saveCredentials(username, key)` overload was removed. Both are internal as of this release; they are noted here for anyone who had been importing them.

Existing stored credentials keep working without re-authenticating: the API key itself is unchanged, and the now-unused `apiUsername` field is ignored and dropped the next time credentials are written. Run `paubox auth status` to confirm.

Because this is a major release, `^0.4.0` ranges will not resolve to 1.0.0. Upgrade explicitly:

```bash
npm install -g paubox-cli@latest
```

### Features

* declare stable public API and drop username from authentication ([#40](https://github.com/Paubox/paubox-cli/issues/40)) ([3b281c8](https://github.com/Paubox/paubox-cli/commit/3b281c8ec2d3ca3290e639566cbc5a43e3a27916))

## [0.4.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v0.3.0...paubox-cli-v0.4.0) (2026-08-13)


### Features

* add authenticated Forms API commands via scoped API keys ([#33](https://github.com/Paubox/paubox-cli/issues/33)) ([e7ecbe8](https://github.com/Paubox/paubox-cli/commit/e7ecbe8f34f4d12d0e5ad697aeda2b382eff09b0))

## [0.3.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v0.2.0...paubox-cli-v0.3.0) (2026-05-21)


### Features

* add paubox forms command group ([#15](https://github.com/Paubox/paubox-cli/issues/15)) ([4568eeb](https://github.com/Paubox/paubox-cli/commit/4568eeb0f5022ea9531f14c86ed0e9f95ad6d6eb))
* Windows support and paubox forms command group ([#17](https://github.com/Paubox/paubox-cli/issues/17)) ([39b24f9](https://github.com/Paubox/paubox-cli/commit/39b24f9778a5e4b59a6a9c551d751f47fd817724))


### Bug Fixes

* point forms API at apx.paubox.com gateway ([#18](https://github.com/Paubox/paubox-cli/issues/18)) ([7a25a98](https://github.com/Paubox/paubox-cli/commit/7a25a98245d625c8204bcbf14bbe0c2952a6975b))

## [0.2.0](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v0.1.3...paubox-cli-v0.2.0) (2026-05-21)


### Features

* add Windows support ([3d647db](https://github.com/Paubox/paubox-cli/commit/3d647db2f8e542f166a7e4a10e84e818c0f143d2))
* add Windows support ([40efc48](https://github.com/Paubox/paubox-cli/commit/40efc487fdc42949e6fc316d3c4cdabcf8a11788))

## [0.1.3](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v0.1.2...paubox-cli-v0.1.3) (2026-05-20)


### Bug Fixes

* chain publish job after release-please in the same workflow ([16943c2](https://github.com/Paubox/paubox-cli/commit/16943c2f59f10b32663c345a726b4f9e85a7bc95))
* chain publish job after release-please in the same workflow ([dd0293e](https://github.com/Paubox/paubox-cli/commit/dd0293e82dc51e0a4ad493081033e6712e93f76f))
* read CLI version from package.json instead of hardcoding it ([eac4434](https://github.com/Paubox/paubox-cli/commit/eac4434a4aa1a0d89747ccec63d053f97aac61a7))
* read CLI version from package.json instead of hardcoding it ([ee945b0](https://github.com/Paubox/paubox-cli/commit/ee945b0243e5e05b28348c12f23d9f0118281a9b))

## [0.1.2](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v0.1.1...paubox-cli-v0.1.2) (2026-05-20)


### Bug Fixes

* capitalize Paubox in repo URLs to match OIDC claim casing ([61a821b](https://github.com/Paubox/paubox-cli/commit/61a821b5f8f49e0f153660f3deffde4f09c4ace3))
* capitalize Paubox in repo URLs to match OIDC claim casing ([bb91834](https://github.com/Paubox/paubox-cli/commit/bb9183461ed632f1c9799e82d8aa91d477478819))
* match release-please tag pattern in publish workflow ([22a14d8](https://github.com/Paubox/paubox-cli/commit/22a14d84334dc424a14d6536e43990a816304f3f))
* match release-please tag pattern in publish workflow ([515a3a9](https://github.com/Paubox/paubox-cli/commit/515a3a9fbf6bc7be670206d687eb568351587a85))
* upgrade npm before publishing for Trusted Publishing OIDC support ([3bc7b0b](https://github.com/Paubox/paubox-cli/commit/3bc7b0bc9ee424024edf72136fe6ce56fc97aa52))
* upgrade npm before publishing for Trusted Publishing OIDC support ([45ffe0a](https://github.com/Paubox/paubox-cli/commit/45ffe0a250ede746aa5d1efa96a0fdff93a04f52))
* use Node 24 (with bundled npm 11) for publish workflow ([48299ce](https://github.com/Paubox/paubox-cli/commit/48299cee6e81e5eb02b9ba7896b0b16580c4ad09))
* use Node 24 (with bundled npm 11) for publish workflow ([3f42ee1](https://github.com/Paubox/paubox-cli/commit/3f42ee15cb17ea10f4a173dce540c0cd73fc6e1f))

## [0.1.1](https://github.com/Paubox/paubox-cli/compare/paubox-cli-v0.1.0...paubox-cli-v0.1.1) (2026-05-20)

### Bug Fixes

* make local dev and pack reliable ([6cb8236](https://github.com/Paubox/paubox-cli/commit/6cb8236194453da381ba884d8557f93b77bf3823))
* skip POSIX permission assertion on Windows ([e979f2d](https://github.com/Paubox/paubox-cli/commit/e979f2dd8da24e5f25912448258dfa1ea128f4dd))
