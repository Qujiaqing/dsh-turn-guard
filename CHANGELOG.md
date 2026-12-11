# Changelog

All notable changes to this project are documented here.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

[Unreleased]: https://github.com/Qujiaqing/dsh-turn-guard/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/Qujiaqing/dsh-turn-guard/releases/tag/v1.1.0