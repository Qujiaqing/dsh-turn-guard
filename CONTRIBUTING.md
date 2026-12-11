# Contributing to dsh-turn-guard

Thanks for taking the time to contribute.

## Before you open an issue

- **A turn cap still hit?** Include the provider, the model, the exact error text,
  and roughly how many model calls the session had made. Providers count
  differently and the thresholds are calibrated per provider.
- **Plugin not activating?** Check `plugin_manager { action: "list_plugins" }` for
  `include:turn-guard`; if you replaced an existing install, restart DSH — bundle
  replacement needs a fresh module generation.
- **Compaction rungs doing nothing?** Confirm `compaction-basic` is enabled in your
  profile. Without a `compaction` service the plugin can only rotate identity.

## Development setup

```bash
git clone https://github.com/Qujiaqing/dsh-turn-guard.git
cd dsh-turn-guard
npm run check    # syntax-check every source file
npm test         # 30 unit tests, no dependencies
```

There is no build step and no runtime dependency. Plain ESM, Node ≥ 18.20.8.

## Project layout

| Path | Responsibility |
| --- | --- |
| `src/index.js` | `apply()` — reads config, wires events, owns the two stages |
| `src/lib/counter.js` | Per-session turn accounting and throttle windows |
| `src/lib/identity.js` | Turn-limit detection, hashing, rotation keys |
| `src/lib/prevention.js` | Pre-emptive compaction primitive |
| `src/lib/recovery.js` | The two-rung recovery ladder |
| `test/` | `node:test` suites |

## Ground rules for changes

1. **Fail-open is not negotiable.** A guard that breaks a conversation is worse
   than no guard. Wrap advice in `try`/`catch`, always delegate with `next()`, and
   never let a logging call throw.
2. **Reset on evidence.** The counter may only clear when a compaction is proven to
   have happened (`replaceGeneration` advanced) or when the provider confirms a cap.
3. **Never lose the session.** Recovery must not append a custom session event, end
   the turn, or create a new session. Rotation touches outgoing headers only.
4. **Keep the modules pure where possible.** `counter`, `identity`, and the header
   rewriting in `recovery` take plain values and are unit-testable without DSH.
5. **Add a test with the fix.** A bug fix without a regression test is not done.

## Testing recovery changes

The recovery ladder is driven through a stub context:

```js
const recovery = new Recovery({
  ctx: { logger: { warn: () => {} } },
  forceCompaction: true,
  rotateIdentity: true,
  maxAttempts: 3,
  compact: async () => false,   // false = nothing compacted → rotate
  resetCount: () => {},
});
```

See `test/recovery.test.js` for the full set of scenarios: delegation for unrelated
failures, the compaction rung, the rotation rung, repeated rotations within a turn,
budget exhaustion, and abort handling.

## Commit messages

Use the conventional prefix so the changelog stays automatable:

```text
feat: rotate identity when compaction finds no safe range
fix: keep counter when compaction returns without compacting
docs: explain why prevention and recovery are both required
test: cover budget refill on idle
```

## Pull requests

- One topic per PR.
- `npm run check && npm test` must pass.
- Describe what you observed before the change, not only what you changed.
- If the change affects the recovery ladder, state which rung you touched and why
  the other rung is unaffected.

## Reporting security issues

Do **not** open a public issue. See [SECURITY.md](SECURITY.md).

## License

By contributing you agree that your contribution is licensed under the
[MIT License](LICENSE).