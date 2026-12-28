/**
 * dsh-turn-guard — keep a DSH session alive across a provider's per-conversation
 * model-turn cap.
 *
 * Providers such as xingchi (星驰), chatflowsai and various OpenAI-compatible
 * relays cap how many times one conversation may call the model (commonly 100).
 * Past the cap they answer:
 *
 * ```text
 * 400 {"code":"session_turn_limit_exceeded",
 *      "message":"a conversation reached 100 model turns; run /compact or /new"}
 * ```
 *
 * That failure kills the running task. This plugin removes it in two stages:
 *
 * - **Prevention** — every real model call is counted per session. At the soft
 *   limit the plugin warns; at the hard limit it schedules a pre-emptive
 *   compaction for the next step boundary, before the provider can refuse.
 * - **Recovery** — if a cap is still hit, the plugin compacts the replayed
 *   region and, when nothing is left to compact, rotates the conversation
 *   identity headers so the provider sees a fresh conversation. Either way the
 *   same step retries inside the same session: no new session, no lost
 *   transcript, no lost window.
 *
 * Every path is fail-open. A broken plugin must never break a conversation, so
 * all advice is wrapped in `try`/`catch` and every hook delegates with `next()`.
 *
 * ## Where the pre-emptive compaction runs
 *
 * A compaction opens a `compaction/start` … `compaction/end` bracket in the
 * session log. Starting one inside a step and letting `turn/end` arrive before
 * the bracket closes leaves the log unreadable. The model-call waterfall
 * therefore only *decides* to compact; the work happens in the next
 * `agent/pre-step` waterfall, awaited, so the bracket is always closed before the
 * step proceeds.
 *
 * ## Host compatibility
 *
 * DSH 0.4 replaced `agent/request-error` with `agent/request-finish`, which
 * reports a `FinishReason` rather than a bare failure. Both names are
 * registered; a host dispatches only the one it has, so one build serves
 * 0.2 / 0.3 and 0.4+ without a separate branch.
 *
 * @module dsh-turn-guard
 */

import { TurnCounter, countsTowardTurnCap } from './lib/counter.js';
import { compactSession } from './lib/prevention.js';
import { Recovery } from './lib/recovery.js';
import { describe } from './lib/identity.js';

export { countsTowardTurnCap };

/**
 * @typedef {object} TurnGuardConfig
 * @property {number} [softLimit=60] Model calls after which the plugin warns.
 * @property {number} [hardLimit=80] Model calls after which the plugin compacts pre-emptively.
 * @property {boolean} [autoCompact=true] Whether the hard limit compacts.
 * @property {boolean} [forceCompaction=true] Whether recovery may compact before rotating.
 * @property {boolean} [rotateIdentity=true] Whether recovery may rotate conversation identity.
 * @property {number} [maxAttempts=3] Recovery attempts allowed per turn.
 */

const DEFAULTS = Object.freeze({
  softLimit: 60,
  hardLimit: 80,
  autoCompact: true,
  forceCompaction: true,
  rotateIdentity: true,
  maxAttempts: 3,
});

/**
 * Read a positive integer from configuration, falling back to a default.
 *
 * @param {unknown} value
 * @param {number} fallback
 * @returns {number}
 */
function positiveInteger(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/**
 * Read a boolean from configuration, falling back to a default.
 *
 * @param {unknown} value
 * @param {boolean} fallback
 * @returns {boolean}
 */
function booleanFlag(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

/**
 * Resolve user configuration against the defaults.
 *
 * @param {TurnGuardConfig | undefined} config
 * @returns {Required<TurnGuardConfig>}
 */
function resolveConfig(config) {
  return {
    softLimit: positiveInteger(config?.softLimit, DEFAULTS.softLimit),
    hardLimit: positiveInteger(config?.hardLimit, DEFAULTS.hardLimit),
    autoCompact: booleanFlag(config?.autoCompact, DEFAULTS.autoCompact),
    forceCompaction: booleanFlag(config?.forceCompaction, DEFAULTS.forceCompaction),
    rotateIdentity: booleanFlag(config?.rotateIdentity, DEFAULTS.rotateIdentity),
    maxAttempts: positiveInteger(config?.maxAttempts, DEFAULTS.maxAttempts),
  };
}

/**
 * The per-attempt recovery event this host may dispatch.
 *
 * `agent/request-finish` is DSH 0.4+; `agent/request-error` is 0.3 and earlier.
 * A listener registered for an event the host never dispatches is inert, so
 * registering both keeps one build working across the rename.
 * @type {readonly string[]}
 */
const RECOVERY_EVENTS = Object.freeze(['agent/request-error', 'agent/request-finish']);

/**
 * Install the plugin.
 *
 * @param {any} ctx - The Cordis plugin context supplied by DSH.
 * @param {TurnGuardConfig} [config] - The row's `config` from `cordis.patch.yml`.
 * @returns {void}
 */
export function apply(ctx, config) {
  const settings = resolveConfig(config);
  const counter = new TurnCounter();

  /**
   * @param {string} message
   * @returns {void}
   */
  const warn = (message) => {
    try {
      ctx.logger?.warn?.(message);
    } catch {
      /* logging must never break a model call */
    }
  };

  const recovery = new Recovery({
    ctx,
    forceCompaction: settings.forceCompaction,
    rotateIdentity: settings.rotateIdentity,
    maxAttempts: settings.maxAttempts,
    compact: (sessionId, signal) => compactSession(ctx, sessionId, signal),
    resetCount: (sessionId) => counter.reset(sessionId),
  });

  // ─────────────────────────  Prevention  ─────────────────────────

  // Decide only. Nothing is compacted here: see the module comment.
  ctx.on('llm/stream', (options, next) => {
    try {
      if (countsTowardTurnCap(options)) {
        const sessionId = options.sessionId;
        const turns = counter.bump(sessionId);
        const now = Date.now();

        if (turns >= settings.softLimit && turns < settings.hardLimit && counter.canWarn(sessionId, now)) {
          counter.markWarned(sessionId, now);
          warn(
            `turn-guard: session ${sessionId} at ${turns} model calls `
              + `(soft=${settings.softLimit}, hard=${settings.hardLimit}) — consider wrapping up or /compact`,
          );
        }

        if (settings.autoCompact && turns >= settings.hardLimit && counter.canCompact(sessionId, now)) {
          counter.markCompacted(sessionId, now);
          counter.pendingCompaction.add(sessionId);
          warn(`turn-guard: session ${sessionId} hit ${turns} model calls (hard=${settings.hardLimit}) — compaction scheduled for the next step boundary`);
        }
      }
    } catch (error) {
      warn(`turn-guard: llm/stream observer failed (fail-open): ${describe(error)}`);
    }
    return next();
  });

  // Run the scheduled compaction between steps and await it before the step
  // admits its messages, so the compaction bracket is never left open.
  ctx.on('agent/pre-step', async (payload, next) => {
    try {
      const sessionId = payload?.agent?.session?.id ?? payload?.agent?.id;
      if (typeof sessionId === 'string' && counter.pendingCompaction.has(sessionId)) {
        counter.pendingCompaction.delete(sessionId);
        if (!payload?.signal?.aborted) {
          const compacted = await compactSession(ctx, sessionId, payload.signal);
          if (compacted) {
            counter.reset(sessionId);
            warn(`turn-guard: compacted session ${sessionId} pre-emptively at the step boundary`);
          }
        }
      }
    } catch (error) {
      warn(`turn-guard: pre-step compaction failed (fail-open): ${describe(error)}`);
    }
    return next();
  });

  // ─────────────────────────  Recovery  ─────────────────────────

  for (const event of RECOVERY_EVENTS) {
    ctx.on(event, (payload, next) => (
      event === 'agent/request-finish'
        ? recovery.handleFinish(payload, next)
        : recovery.handleError(payload, next)
    ));
  }

  ctx.on('llm-pi-ai/request-headers', (request, headers, next) => {
    const result = next();
    return recovery.applyHeaders(request, result);
  });

  // A fresh turn starts a fresh recovery budget.
  ctx.on('agent/turn-stopping', ({ agent }) => recovery.resetBudget(agent));
  ctx.on('agent/status', ({ agent, status }) => {
    if (status === 'idle') recovery.resetBudget(agent);
  });

  // DSH 0.4 passes the Session to `session/disposed`; older hosts passed `{ id }`.
  ctx.on('session/disposed', (session) => {
    const id = session?.id ?? session?.session?.id;
    if (typeof id === 'string' && id.length > 0) counter.forget(id);
  });

  ctx.on('dispose', () => {
    counter.clear();
    recovery.clear();
  });
}
