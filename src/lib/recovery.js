/**
 * Recovery: turn a hit model-turn cap into a same-step retry.
 *
 * DSH 0.4 renamed the per-attempt recovery surface from `agent/request-error`
 * to `agent/request-finish`, and the finished attempt now reports a
 * `FinishReason` instead of a bare failure. Both shapes are handled here so one
 * build serves 0.2 / 0.3 (legacy event) and 0.4+ (current event).
 *
 * @module lib/recovery
 */

import {
  IDENTITY_HEADERS,
  describe,
  identityBase,
  isTurnLimitFailure,
  rotationKey,
} from './identity.js';

/**
 * A recovery decision the agent loop understands.
 * `retry` re-runs the same step of the same turn; it does not end the turn.
 * @typedef {{ kind: 'retry', beforeResend?: () => Promise<void> } | undefined} RequestAction
 */

/**
 * Extract the failure from a finish reason, or `undefined` when the attempt did
 * not fail.
 *
 * @param {{ kind?: string, failure?: unknown } | undefined} reason
 * @returns {{ message?: string, code?: string } | undefined}
 */
function failureOf(reason) {
  if (!reason || typeof reason !== 'object') return undefined;
  return reason.kind === 'error' || reason.kind === 'aborted'
    ? /** @type {any} */ (reason.failure)
    : undefined;
}

/**
 * Read a session id off an agent, tolerating both the minimal declaration and
 * the live object which carries `session`.
 *
 * @param {any} agent
 * @returns {string}
 */
function sessionIdOf(agent) {
  const id = agent?.session?.id ?? agent?.id;
  return typeof id === 'string' ? id : '';
}

/**
 * Normalize either event shape into the fields the ladder needs.
 *
 * @param {any} payload
 * @param {'finish' | 'error'} shape
 * @returns {{ agent: any, failure: any, provider: string, model: string, step: number | undefined, signal: AbortSignal | undefined } | undefined}
 */
function normalize(payload, shape) {
  if (!payload || typeof payload !== 'object') return undefined;
  if (shape === 'finish') {
    return {
      agent: payload.agent,
      failure: failureOf(payload.reason),
      provider: payload.config?.provider ?? '',
      model: payload.config?.model ?? '',
      step: payload.step,
      signal: payload.signal,
    };
  }
  return {
    agent: payload.agent,
    failure: payload.failure,
    provider: payload.provider ?? '',
    model: payload.config?.model ?? '',
    step: payload.step,
    signal: payload.signal,
  };
}

/**
 * Owns the recovery ladder state for one plugin instance.
 */
export class Recovery {
  /**
   * @param {object} options
   * @param {any} options.ctx - The plugin context.
   * @param {boolean} options.forceCompaction - Whether the first rung may compact.
   * @param {boolean} options.rotateIdentity - Whether the last rung may rotate identity headers.
   * @param {number} options.maxAttempts - Recovery attempts allowed per turn.
   * @param {(sessionId: string, signal?: AbortSignal) => Promise<boolean>} options.compact
   *   Compaction primitive; resolves `true` only when a compaction landed.
   * @param {(sessionId: string) => void} options.resetCount
   *   Resets the guard's own counter for a session.
   */
  constructor({ ctx, forceCompaction, rotateIdentity, maxAttempts, compact, resetCount }) {
    this.ctx = ctx;
    this.forceCompaction = forceCompaction;
    this.rotateIdentity = rotateIdentity;
    this.maxAttempts = maxAttempts;
    this.compact = compact;
    this.resetCount = resetCount;
    /** @type {Map<string, { identity: string, count: number }>} rotationKey -> active rotation */
    this.rotations = new Map();
    /** @type {WeakMap<object, number>} agent -> attempts spent in the current turn */
    this.attempts = new WeakMap();
  }

  /**
   * Handle one finished request attempt (`agent/request-finish`, DSH 0.4+).
   *
   * @param {any} payload
   * @param {() => Promise<RequestAction>} next
   * @returns {Promise<RequestAction>}
   */
  async handleFinish(payload, next) {
    return this.recover(normalize(payload, 'finish'), next);
  }

  /**
   * Handle one failed request attempt (`agent/request-error`, DSH <= 0.3).
   *
   * @param {any} payload
   * @param {() => Promise<RequestAction>} next
   * @returns {Promise<RequestAction>}
   */
  async handleError(payload, next) {
    return this.recover(normalize(payload, 'error'), next);
  }

  /**
   * The shared ladder. Never throws: any internal failure delegates to `next()`.
   *
   * @param {{ agent: any, failure: any, provider: string, model: string, step?: number, signal?: AbortSignal } | undefined} input
   * @param {() => Promise<RequestAction>} next
   * @returns {Promise<RequestAction>}
   */
  async recover(input, next) {
    if (input === undefined) return next();
    const { agent, failure, provider, model, step, signal } = input;

    try {
      if (!isTurnLimitFailure(failure)) return next();
      if (signal?.aborted) return next();

      const sessionId = sessionIdOf(agent);
      if (sessionId.length === 0) return next();

      const used = this.attempts.get(agent) ?? 0;
      if (used >= this.maxAttempts) {
        this.log(
          `turn-guard: ${this.maxAttempts} recovery attempt(s) did not clear the cap for `
            + `"${provider || '?'}"; leaving the original failure to the caller`,
        );
        return next();
      }
      this.attempts.set(agent, used + 1);

      // A hit cap means the local count drifted from the provider's window:
      // the provider has no turns left, so start a fresh local baseline.
      this.resetCount(sessionId);

      // Rung 1: do what the provider's own message recommends — compact.
      // A throwing compaction must not abort the ladder: it counts as
      // "nothing compacted" and falls through to identity rotation.
      if (this.forceCompaction && used === 0) {
        let compacted = false;
        try {
          compacted = await this.compact(sessionId, signal);
        } catch (error) {
          this.log(`turn-guard: forced compaction failed (fail-open): ${describe(error)}`);
        }
        if (compacted && !signal?.aborted) {
          this.log(
            `turn-guard: compacted the replayed region ("${provider || '?'}" hit its `
              + `per-conversation turn cap); retrying step ${step} in the same session`,
          );
          return { kind: 'retry' };
        }
      }

      // Rung 2: nothing left to compact — present a fresh conversation identity
      // while keeping this DSH session, its transcript, and its window intact.
      if (this.rotateIdentity) {
        const key = rotationKey(sessionId, provider, model);
        const previous = this.rotations.get(key);
        const count = (previous?.count ?? 0) + 1;
        const identity = `${identityBase(sessionId)}r${count}`;
        this.rotations.set(key, { identity, count });
        this.log(
          `turn-guard: rotating the conversation identity sent to "${provider || '?'}" `
            + `to "${identity}" for step ${step}; the DSH session and transcript are unchanged`,
        );
        return { kind: 'retry' };
      }

      return next();
    } catch (error) {
      this.log(`turn-guard: recovery handler failed, leaving the original failure to the caller (${describe(error)})`);
      return next();
    }
  }

  /**
   * Rewrite the conversation identity headers for a rotated session.
   *
   * @param {{ sessionId?: string, provider?: string, model?: string }} request
   * @param {Headers | undefined} headers - The headers produced by earlier listeners.
   * @returns {Headers | undefined} The rewritten headers, or the original ones.
   */
  applyHeaders(request, headers) {
    try {
      const sessionId = request?.sessionId;
      if (typeof sessionId !== 'string' || sessionId.length === 0) return headers;
      const rotation = this.rotations.get(rotationKey(sessionId, request?.provider ?? '', request?.model ?? ''));
      if (rotation === undefined) return headers;
      const target = new Headers(headers ?? undefined);
      for (const name of IDENTITY_HEADERS) target.set(name, rotation.identity);
      return target;
    } catch {
      return headers;
    }
  }

  /**
   * Give an agent a fresh recovery budget for its next turn.
   *
   * @param {object} agent
   * @returns {void}
   */
  resetBudget(agent) {
    this.attempts.delete(agent);
  }

  /**
   * Drop all recovery state.
   *
   * @returns {void}
   */
  clear() {
    this.rotations.clear();
  }

  /**
   * @param {string} message
   * @returns {void}
   */
  log(message) {
    try {
      this.ctx.logger?.warn?.(message);
    } catch {
      /* logging must never break recovery */
    }
  }
}
