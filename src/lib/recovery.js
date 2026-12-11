/**
 * Recovery: turn a hit cap into a same-session retry.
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
 * @typedef {{ kind: 'retry' } | undefined} RequestErrorAction
 */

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
   * @param {(sessionId: string, count?: number) => void} options.resetCount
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
   * Handle one failed model request.
   *
   * @param {{ agent: any, provider?: string, failure: any, step?: number, signal?: AbortSignal }} payload
   * @param {() => Promise<RequestErrorAction>} next - Delegate to the remaining listeners.
   * @returns {Promise<RequestErrorAction>}
   */
  async handle(payload, next) {
    const { agent, provider, failure, step, signal } = payload;
    try {
      if (!isTurnLimitFailure(failure)) return next();
      if (signal?.aborted) return next();

      const sessionId = agent?.session?.id;
      if (typeof sessionId !== 'string' || sessionId.length === 0) return next();
      const model = agent.session?.requestContext?.()?.model ?? '';

      const used = this.attempts.get(agent) ?? 0;
      if (used >= this.maxAttempts) {
        this.log(
          `turn-guard: ${this.maxAttempts} recovery attempt(s) did not clear the cap for `
            + `"${provider ?? '?'}"; leaving the original failure to the caller`,
        );
        return next();
      }
      this.attempts.set(agent, used + 1);

      // A hit cap means the local count drifted from the provider's window:
      // the provider has no turns left, so start a fresh local baseline.
      this.resetCount(sessionId);

      // Rung 1: do what the provider's own message recommends — compact.
      if (this.forceCompaction && used === 0) {
        const compacted = await this.compact(sessionId, signal);
        if (compacted && !signal?.aborted) {
          this.log(
            `turn-guard: compacted the replayed region ("${provider ?? '?'}" hit its `
              + `per-conversation turn cap); retrying step ${step} in the same session`,
          );
          return { kind: 'retry' };
        }
      }

      // Rung 2: nothing left to compact — present a fresh conversation identity
      // while keeping this DSH session, its transcript, and its window intact.
      if (this.rotateIdentity) {
        const key = rotationKey(sessionId, provider ?? '', model);
        const previous = this.rotations.get(key);
        const count = (previous?.count ?? 0) + 1;
        const identity = `${identityBase(sessionId)}r${count}`;
        this.rotations.set(key, { identity, count });
        this.log(
          `turn-guard: rotating the conversation identity sent to "${provider ?? '?'}" `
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
