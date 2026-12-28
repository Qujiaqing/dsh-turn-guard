# Session turn guard

Providers cap how many times one conversation may call the model — 100 turns is a common ceiling. Past it they answer `400 session_turn_limit_exceeded`, and the running task dies where it stands. This plugin puts **prevention** and **recovery** in one bundle.

## Two stages

### Stage 1 · Prevention, before the cap

- Every real model call increments a per-session counter via `llm/stream` (including tool loops and retries) — the most accurate local proxy for "turns". A request that declares a `purpose` (the compaction summarizer, a session title, a timeline report) is not part of the conversation's turn sequence and is not counted
- **Soft limit** (default 60): a log warning to wrap up or `/compact`
- **Hard limit** (default 80): pre-emptive `compaction.compactIfNeeded`
  - The model call in flight never waits on it: the decision is taken at the `llm/stream` waterfall
  - The compaction itself runs at the next `agent/pre-step` boundary, where the agent loop awaits it — a compaction is a session-log transaction (`compaction/start` … `compaction/end`), and the log only stays readable while that bracket closes inside the turn
  - The counter resets only when `replaceGeneration` actually advanced, i.e. the compaction landed

### Stage 2 · Recovery, after the cap

`agent/request-error` catches the turn-cap failure and walks a ladder:

1. **Force-compact** the replayed region (`context-overflow`) → on success, `retry` the same step
2. **Rotate conversation identity**: `session_id` / `x-session-id` / `x-client-request-id` become a deterministic token (`tlr<hash>r<n>`), so the provider sees a fresh conversation → `retry`

Both paths end in `{ kind: "retry" }`. They produce **no `turn/end`**, create **no new DSH session**, and lose **no transcript** — the window stays exactly as it was. Rotation rewrites outgoing headers only; nothing local changes.

Recovery is budgeted per turn (`maxAttempts`, default 3) and refills on `agent/turn-stopping` or `agent/status: idle`.

## Why both stages are required

Measured conclusion from a long-lived session: **compaction does not reset the provider's count.** The context window is freed, but the turn tally keeps climbing. So:

- Prevention alone — compaction can fail (large tool outputs yield `no safe compaction range`), and the cap is still hit
- Recovery alone — every session eats a 400 first, and the user sees the failure banner
- **Both** — the pre-emptive compaction avoids most caps, and identity rotation is the deterministic fallback when one lands anyway

## Configuration

```yaml
config:
  softLimit: 60         # soft limit: log warning
  hardLimit: 80         # hard limit: pre-emptive compaction (leave ~20 turns of margin)
  autoCompact: true     # false = warn only, never compact on your behalf
  forceCompaction: true # whether recovery compacts before rotating
  rotateIdentity: true  # whether recovery may rotate identity headers; off means compaction-only
  maxAttempts: 3        # recovery attempts allowed per turn
```

For a more conservative posture, lower `hardLimit` to 70.

## Known limitations

- Turn counting is in-process. A DSH restart starts every session from zero, which biases toward compacting early — harmless.
- The provider's window is invisible. A local count of 59–83 has coincided with a full provider window, so `hardLimit` keeps a margin.
- Identity rotation assumes the provider keys the cap on request headers. If it counts per account or per token, step 2 has no effect and only compaction remains.
- Everything is fail-open: exceptions are logged and never block a request.
