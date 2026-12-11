/**
 * Per-session turn accounting: the "model call" counter that stands in for the
 * provider's invisible per-conversation turn count.
 * @module lib/counter
 */

/**
 * A counter records how many model calls one session has made since its last
 * reset, plus the throttle deadlines that keep warnings and compactions from
 * firing on every single call.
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
   * Whether a pre-emptive compaction may fire for this session now.
   *
   * Compaction is throttled with a `>=` window so that a session which just
   * compacted cannot compact again inside the same window, while a session
   * that never compacted is never blocked by its initial "never" state.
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
   * Mark a pre-emptive compaction as started now.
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
  }
}
