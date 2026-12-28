/**
 * Per-session turn accounting: the "model call" counter that stands in for the
 * provider's invisible per-conversation turn count.
 * @module lib/counter
 */

/**
 * Request purposes that must not advance the provider's turn counter.
 *
 * The compaction summarizer issues its own model request on the same session.
 * Counting it would let a compaction push the session closer to the very cap it
 * was meant to avoid, and a hard-limit compaction could then retrigger itself.
 * @type {ReadonlySet<string>}
 */
const AUXILIARY_PURPOSES = new Set([
  'compaction',
  'session-title',
  'timeline-report',
  'cot-translation',
]);

/**
 * Whether one model call counts against the provider's per-conversation cap.
 *
 * @param {{ sessionId?: string, purpose?: string } | undefined} options
 * @returns {boolean} `true` for an ordinary conversation request.
 */
export function countsTowardTurnCap(options) {
  if (typeof options?.sessionId !== 'string' || options.sessionId.length === 0) return false;
  const purpose = options.purpose;
  if (typeof purpose !== 'string' || purpose.length === 0) return true;
  return !AUXILIARY_PURPOSES.has(purpose);
}

/**
 * A counter records how many model calls one session has made since its last
 * reset, the throttle deadlines that keep warnings and compactions from firing
 * on every single call, and the sessions whose pre-emptive compaction is still
 * owed at the next step boundary.
 */
export class TurnCounter {
  /**
   * @param {object} [options]
   * @param {number} [options.warnThrottleMs=60000] - Minimum gap between soft warnings.
   * @param {number} [options.compactThrottleMs=30000] - Minimum gap between pre-emptive compactions.
   */
  constructor({ warnThrottleMs = 60_000, compactThrottleMs = 30_000 } = {}) {
    /** @type {Map<string, number>} sessionId -> model call count */
    this.counts = new Map();
    /** @type {Map<string, number>} sessionId -> last soft warning timestamp */
    this.warnedAt = new Map();
    /** @type {Map<string, number>} sessionId -> last pre-emptive compaction timestamp */
    this.compactedAt = new Map();
    /**
     * Sessions whose pre-emptive compaction was decided during a model call and
     * is owed at the next step boundary. Compacting inside a step would leave an
     * open `compaction/start` … `compaction/end` bracket across `turn/end`, which
     * makes the session log unreadable.
     * @type {Set<string>}
     */
    this.pendingCompaction = new Set();
    this.warnThrottleMs = warnThrottleMs;
    this.compactThrottleMs = compactThrottleMs;
  }

  /**
   * Record one model call and return the new count.
   *
   * @param {string} sessionId
   * @returns {number} The count after this call.
   */
  bump(sessionId) {
    const next = (this.counts.get(sessionId) ?? 0) + 1;
    this.counts.set(sessionId, next);
    return next;
  }

  /**
   * @param {string} sessionId
   * @returns {number} The current count, or 0 for an unknown session.
   */
  get(sessionId) {
    return this.counts.get(sessionId) ?? 0;
  }

  /**
   * Reset a session's count, e.g. after a successful compaction or a hit cap.
   *
   * @param {string} sessionId
   * @param {number} [value=0] - The new count.
   * @returns {void}
   */
  reset(sessionId, value = 0) {
    this.counts.set(sessionId, value);
    this.compactedAt.delete(sessionId);
    this.pendingCompaction.delete(sessionId);
  }

  /**
   * Whether a soft warning may fire for this session now.
   *
   * @param {string} sessionId
   * @param {number} now - Current epoch milliseconds.
   * @returns {boolean}
   */
  canWarn(sessionId, now) {
    const last = this.warnedAt.get(sessionId);
    return last === undefined || now - last > this.warnThrottleMs;
  }

  /**
   * Whether a pre-emptive compaction may be scheduled for this session now.
   *
   * @param {string} sessionId
   * @param {number} now - Current epoch milliseconds.
   * @returns {boolean}
   */
  canCompact(sessionId, now) {
    const last = this.compactedAt.get(sessionId);
    if (last === undefined) return true;
    return now - last >= this.compactThrottleMs;
  }

  /**
   * Mark a soft warning as emitted now.
   *
   * @param {string} sessionId
   * @param {number} now
   * @returns {void}
   */
  markWarned(sessionId, now) {
    this.warnedAt.set(sessionId, now);
  }

  /**
   * Mark a pre-emptive compaction as scheduled now.
   *
   * @param {string} sessionId
   * @param {number} now
   * @returns {void}
   */
  markCompacted(sessionId, now) {
    this.compactedAt.set(sessionId, now);
  }

  /**
   * Drop all state for a session that left the registry.
   *
   * @param {string} sessionId
   * @returns {void}
   */
  forget(sessionId) {
    this.counts.delete(sessionId);
    this.warnedAt.delete(sessionId);
    this.compactedAt.delete(sessionId);
    this.pendingCompaction.delete(sessionId);
  }

  /**
   * Drop all state.
   *
   * @returns {void}
   */
  clear() {
    this.counts.clear();
    this.warnedAt.clear();
    this.compactedAt.clear();
    this.pendingCompaction.clear();
  }
}
