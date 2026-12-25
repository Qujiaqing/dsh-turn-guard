# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.2.0] — 2026-12-25

Distribution release: the plugin can now be installed three ways instead of one.

### Added

- **npm packaging.** `files` narrowed to the runtime surface, `exports` maps the
  library modules, and the tarball ships 17 files with no tests or CI config.
  Install with `dsh plugin --profile <profile> add dsh-turn-guard`.
- **Plugin market index.** `market/index.json` follows the DSH plugin-index
  format (`format: 1`, localized title/description, per-version `source: npm`
  and `engines.dsh`), so the repository can be added as a Discover index via
  either a Git source or the jsDelivr JSON source.
- **Manual install path documented** for offline or audited machines: vendor
  directory, `dependencies` entry, `dsh.profile.bundles` entry.
- **`engines.dsh`** declaring `^0.2.2-rc.5 || ^0.3.0-rc.4`, so an incompatible
  host refuses the install with `incompatible-version` instead of loading a
  plugin whose events it does not dispatch.
- **`scripts/verify-market.mjs`** (`npm run market:verify`): validates the index
  against the package manifest — format version, localized fields, dist-tags
  versus `versions`, source type, engine ranges, and name/version agreement.
- `npm run pack:tgz` for producing the manual-install archive.

### Changed

- Both READMEs restructured around the three install routes, with the
  compatibility range stated explicitly and the profile-name question answered
  inline.
- npm and DSH badge URLs now point at the real package and the declared range.

## [1.1.0] — 2026-12-07

First public release.

### Added

- **Prevention stage.** Per-session counting of every real model call through the
  `llm/stream` waterfall, a soft-limit warning, and pre-emptive compaction at the
  hard limit via `compaction.compactIfNeeded`. The local counter resets only when
  the session surface's `replaceGeneration` actually advances.
- **Recovery stage.** `agent/request-error` catches a `session_turn_limit_exceeded`
  (400) failure and walks a two-rung ladder: force a compaction of the replayed
  region, then rotate the conversation identity headers
  (`session_id`, `x-session-id`, `x-client-request-id`) when nothing compacted.
  Both rungs return `{ kind: 'retry' }` for the same step of the same turn.
- Per-turn recovery budget (`maxAttempts`, default 3) that refills on
  `turn-stopping` and on `idle`.
- Configuration through `cordis.patch.yml`: `softLimit`, `hardLimit`,
  `autoCompact`, `forceCompaction`, `rotateIdentity`, `maxAttempts`.
- Deterministic identity rotation: `tlr<8 hex>` FNV-1a hash of the session id plus
  an `r<n>` rotation counter, keyed per session/provider/model.
- English and Chinese display metadata, plugin detail page, and icon.
- 30 unit tests across the counter, identity helpers, and the recovery ladder.

### Changed

- Split the implementation into `src/index.js` plus four focused modules under
  `src/lib/` (`counter`, `identity`, `prevention`, `recovery`).
- Throttle predicates now distinguish "never fired" from "fired at epoch zero", so
  a session that has not compacted yet is never blocked by its initial state.

### Fixed

- A `compaction` service that returns without compacting no longer resets the
  local counter; success is verified through `replaceGeneration`.

[Unreleased]: https://github.com/Qujiaqing/dsh-turn-guard/compare/v1.2.0...HEAD
[1.2.0]: https://github.com/Qujiaqing/dsh-turn-guard/releases/tag/v1.2.0
[1.1.0]: https://github.com/Qujiaqing/dsh-turn-guard/releases/tag/v1.1.0