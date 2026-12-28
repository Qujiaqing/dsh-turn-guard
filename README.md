<div align="center">

<img src="icon.svg" width="96" height="96" alt="dsh-turn-guard icon">

# dsh-turn-guard

**Keep a DeepSeek Harness session alive across a provider's model-turn cap.**

Count model calls · compact pre-emptively · recover a hit cap in the same session

[![npm](https://img.shields.io/npm/v/dsh-turn-guard?color=cb3837&label=npm)](https://www.npmjs.com/package/dsh-turn-guard)
[![license](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![node](https://img.shields.io/badge/node-%3E%3D18.20.8-brightgreen)](package.json)
[![DSH](https://img.shields.io/badge/DeepSeek%20Harness-%5E0.2.2--rc.5%20%7C%7C%20%5E0.3.0--rc.1%20%7C%7C%20%5E0.4.0--rc.1-6f42c1)](package.json)

[English](README.md) · [简体中文](README.zh-CN.md)

</div>

---

## The problem

Many OpenAI-compatible relays cap how many times a single conversation may call
the model — 100 turns is a common ceiling. Past the cap the relay answers:

```text
400 {"type":"invalid_request_error","code":"session_turn_limit_exceeded",
     "message":"This conversation has reached 100 model turns.
                Run /compact to continue with a summarized context,
                or /new to start a new session."}
```

The request fails, the running task dies mid-flight, and everything you were in
the middle of doing stops. The provider names two remedies — compact, or start a
new conversation — and expects you to do them by hand.

Two details make this worse than it looks:

1. **The cap counts model calls, not your messages.** One prompt that runs for
   40 tool calls burns roughly 40 of the 100 turns. Checking "how many times did
   I type something" tells you almost nothing.
2. **Compaction does not reset the count.** Compaction frees context *window*,
   but the provider's turn counter keeps climbing. A session that compacts at 80
   will still hit the cap, only later.

## What this plugin does

`dsh-turn-guard` is a two-stage guard installed as a single DSH bundle.

### Stage 1 — Prevention

Every real model call is counted per session through the `llm/stream` waterfall.
A request that declares a `purpose` — the compaction summarizer, a session
title, a timeline report — is not part of the conversation's turn sequence and
is not counted.

| Turn count | Action |
| --- | --- |
| ≥ `softLimit` (default **60**) | Warn in the log: wrap up or `/compact` |
| ≥ `hardLimit` (default **80**) | Compact pre-emptively through `compaction.compactIfNeeded` |

The model call in flight never waits on the compaction. The decision is taken
at the `llm/stream` waterfall, and the compaction itself runs at the next
`agent/pre-step` boundary, where the agent loop awaits it. That boundary
matters: a compaction is a transaction on the session log
(`compaction/start` … `compaction/end`), and the log only stays readable
while that bracket closes inside the turn. A compaction that runs detached
from the turn can outlive it, and the session then fails to load with
`turn/end crosses an open compaction`.

The local counter resets **only** when the compaction actually landed, verified by
the session surface's `replaceGeneration` advancing — a compaction that found
nothing safe to compact does not clear the counter.

### Stage 2 — Recovery

If the cap is hit anyway, `agent/request-error` catches it and walks a ladder:

| Rung | Action | Result |
| --- | --- | --- |
| 1 | Force a compaction of the replayed region (`context-overflow`) | `{ kind: 'retry' }` |
| 2 | Nothing left to compact → rotate the conversation identity headers | `{ kind: 'retry' }` |

Both rungs end in a retry of **the same step of the same turn**. The DSH session,
its transcript, and its window are untouched: no `turn/end`, no new session,
nothing deleted. Rotation only rewrites what goes out on the wire:

```text
session_id: tlr3f2a9c81r1
x-session-id: tlr3f2a9c81r1
x-client-request-id: tlr3f2a9c81r1
```

The `tlr<8 hex>` prefix is a stable FNV-1a hash of the DSH session id; the `r<n>`
suffix counts rotations for that session/provider/model triple. Because the token
is deterministic, the same session always rotates to the same identity — no
randomness to debug.

Recovery attempts are budgeted per turn (`maxAttempts`, default 3) and the budget
refills when the turn ends or the agent goes idle, so a permanently capped
provider cannot spin forever.

## Does it actually fix the cap?

```text
                 hit the cap
                       │
        ┌──────────────┴──────────────┐
        │                             │
   Prevention                    Recovery
   (60 / 80 turns)               (after the 400)
        │                             │
   compact early                 rung 1: compact
   fewer 400s                    rung 2: rotate identity
        │                             │
        └──────────────┬──────────────┘
                       │
              same session, same turn
```

Compaction alone is **not** enough — the provider still counts turns. Rung 2 is
the part that genuinely clears the ceiling, because a rotated identity is a new
conversation to the provider.

Prevention exists for a different reason: every 400 costs you a round trip, an
aborted tool call, and a visible "处理失败" banner. Catching the limit 20 turns
early means most sessions never see that banner at all.

## Install

Three supported routes. Pick one; they all end in the same bundle row
`include:turn-guard`.

### 1 · From npm (recommended)

```bash
dsh plugin --profile web add dsh-turn-guard
```

Replace `web` with the profile you actually run (`desktop`, or the name shown in
**Plugins**). Restart DSH afterwards so the fresh module generation loads.

> **Install the bare name `dsh-turn-guard`, not a fork.** A republished or
> modified copy cannot receive this repository's package integrity check or
> in-app upgrades.

<details>
<summary>Which profile name do I pass?</summary>

`dsh --profile <name> --dump-config` prints the composed profile. When in doubt,
open **Plugins** and read the profile label above the plugin list. Desktop users
usually run `desktop`; browser-only installs use `web`.
</details>

### 2 · From the DSH plugin market

The plugin index ships in this repository at `market/index.json`. Add it once in
**Discover → 设置 → 插件索引** (Discover → Settings → Plugin index), using either
address:

- **Git source**
  `git+https://github.com/Qujiaqing/dsh-turn-guard.git?path=market%2Findex.json`
- **JSON source**
  `https://cdn.jsdelivr.net/gh/Qujiaqing/dsh-turn-guard@main/market/index.json`

Save, refresh **Discover**, search **Session turn guard**, confirm the package
name reads `dsh-turn-guard`, then install. The market picks the highest release
compatible with your host version.

### 3 · Manual install (offline / audited)

Use this when the machine has no registry access and you want to review the
bytes you install.

1. Download the latest `dsh-turn-guard-<version>.tgz` — either from the
   [npm package page](https://www.npmjs.com/package/dsh-turn-guard) or from a
   GitHub **Release**. `npm pack` in a checkout produces the same file.
2. Place it under the profile's vendor directory:

   ```text
   <DSH_HOME>/profiles/<profile>/vendor/dsh-turn-guard-1.2.0.tgz
   ```

3. Add the dependency to that profile's `package.json`:

   ```json
   "dependencies": {
     "dsh-turn-guard": "file:./vendor/dsh-turn-guard-1.2.0.tgz"
   }
   ```

4. Append `dsh-turn-guard` to `dsh.profile.bundles` in the same file, install
   dependencies, and restart DSH.

   The archive filename must match the version inside it.

### From a local checkout (development)

```bash
git clone https://github.com/Qujiaqing/dsh-turn-guard.git
```

Then either **Plugins** → **Add plugin** and pick the cloned directory, or from an
agent session:

```text
plugin_manager { action: "install_bundle",
                 target: "/absolute/path/to/dsh-turn-guard" }
```

### Verify

```text
plugin_manager { action: "list_plugins" }
```

Look for `include:turn-guard` with `"enabled": true` and
`"fiberPhase": "active"`.

> **Restart after replacing.** Installing a bundle for the first time activates
> through HMR. **Replacing** an already-installed package requires a DSH restart
> to load a fresh JavaScript module generation — the files change on disk and the
> registry updates, but the running process keeps the old code until it restarts.

### Compatibility

`engines.dsh` declares the host versions this release accepts:

```json
"dsh": "^0.2.2-rc.5 || ^0.3.0-rc.1 || ^0.4.0-rc.1"
```

A host outside that range is refused at install time with `incompatible-version`.
Do not request a version exemption; wait for a release that widens the range.

## Configuration

Thresholds live in the bundle's `cordis.patch.yml` and can be overridden in your
profile patch layer (`~/.dsh/profiles/<profile>/cordis.patch.yml`):

```yaml
- id: turn-guard
  name: dsh-turn-guard
  config:
    softLimit: 60         # model calls before the first warning
    hardLimit: 80         # model calls before pre-emptive compaction
    autoCompact: true     # false = warn only, never compact on your behalf
    forceCompaction: true # recovery rung 1: compact before rotating
    rotateIdentity: true  # recovery rung 2: must stay on to clear a hard cap
    maxAttempts: 3        # recovery attempts allowed per turn
```

**Tuning notes**

- If you hit the cap before 80, lower `hardLimit`. Providers count differently;
  some local setups have seen a cap land as early as ~60 local calls.
- Setting `rotateIdentity: false` turns the plugin into compaction-only. It will
  still warn and compact, but a hard cap will surface as a normal failure.
- `softLimit` must be below `hardLimit` for the warning band to exist.

## Requirements

- **DeepSeek Harness** `^0.2.2-rc.5 || ^0.3.0-rc.1 || ^0.4.0-rc.1` — uses `agent/request-error`,
  `llm/stream`, and `llm-pi-ai/request-headers`. Declared in `engines.dsh`, so an
  incompatible host refuses the install instead of loading a plugin that cannot work.
- **`compaction-basic` enabled** — the plugin needs a `compaction` service.
  Without it, compaction rungs are skipped and only identity rotation remains.
  Check with `plugin_manager { action: "list_plugins" }`: the row must read
  `include:compaction-basic` / `"enabled": true`.
- **Node** ≥ 18.20.8

## Design notes

**Fail-open, everywhere.** A guard that breaks conversations is worse than no
guard. Every listener is wrapped in `try`/`catch`, every path delegates with
`next()`, and logging is itself guarded so a broken logger cannot throw.

**Count at `llm/stream`, not at the prompt.** The waterfall wraps every real
streaming model call, including retries and routing. That is the only place where
"one model call" means exactly one provider turn.

**Reset on evidence, not on hope.** The counter clears only when
`replaceGeneration` moves forward. A `compactIfNeeded` that returns without
compacting must not convince the guard it succeeded.

**Rotation is per provider and per model.** Different providers count turns
independently, so `rotationKey` includes both. Rotating for provider A never
disturbs a healthy conversation on provider B.

**Budget per turn, not per session.** `maxAttempts` refills on `turn-stopping`
and on `idle`. A session can recover forever across turns, but one turn cannot
retry indefinitely.

## Layout

```text
dsh-turn-guard/
├── src/
│   ├── index.js              # apply(): wires the two stages to DSH events
│   └── lib/
│       ├── counter.js        # per-session turn accounting + throttles
│       ├── identity.js       # turn-limit detection, hashing, rotation keys
│       ├── prevention.js     # pre-emptive compaction primitive
│       └── recovery.js       # the two-rung recovery ladder
├── test/                     # node:test suites, no dependencies
├── docs/DETAIL.md            # plugin detail page shown in DSH
├── locale/                   # en / zh display metadata
├── cordis.patch.yml          # bundle patch (default configuration)
└── package.json
```

## Development

```bash
npm run check    # syntax-check every source file
npm test         # run the unit suite (30 tests, zero dependencies)
```

The test suite drives the recovery ladder against a stub context and a stub
compaction primitive, so it runs without a DSH installation.

## Limitations

- **Counting is in-process.** A DSH restart starts every session from zero. This
  errs on the side of compacting early, which is safe.
- **The provider's window is invisible.** There is no API that reports "you have
  used N of 100 turns". Thresholds are calibrated guesses; tune them to your
  provider.
- **Rotation assumes header-based identity.** If a provider keys the cap on the
  account or API token instead, rung 2 has no effect and only compaction remains.
- **Native tooling extensions are not covered.** Only `llm-pi-ai` requests pass
  through `llm-pi-ai/request-headers`; a provider reached through another
  extension path will rotate its error handling but not its headers.
- **No new session events.** The plugin writes no custom session events, so a
  session log stays readable by any DSH version.

## Contributing

Issues and pull requests are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md).
Security reports: [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
