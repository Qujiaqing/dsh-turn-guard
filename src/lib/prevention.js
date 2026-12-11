/**
 * Pre-emptive compaction: compact before the provider refuses the request.
 * @module lib/prevention
 */

import { describe } from './identity.js';

/**
 * Default trigger used for pre-emptive compaction.
 * `context-overflow` lets the compaction service force a useful balanced
 * reduction even below its normal pressure threshold.
 * @type {'context-overflow'}
 */
const TRIGGER = 'context-overflow';

/**
 * Locate the live agent that owns one session id.
 *
 * @param {any} ctx - The plugin context.
 * @param {string} sessionId
 * @returns {any | undefined}
 */
function findAgent(ctx, sessionId) {
  const agents = ctx.get?.('agents');
  if (agents === undefined) return undefined;
  const listed = agents.list?.().find((candidate) => candidate?.session?.id === sessionId);
  if (listed !== undefined) return listed;
  return agents.get?.(sessionId);
}

/**
 * Read the compaction service, or `undefined` when the profile has none.
 *
 * @param {any} ctx
 * @returns {any | undefined}
 */
export function getCompaction(ctx) {
  return ctx.get?.('compaction');
}

/**
 * Ask the compaction service to shrink the replayed region of a session.
 *
 * Compaction is only counted as successful when the surface replacement
 * generation advanced; otherwise the service found nothing safe to compact
 * and the caller's count must stay where it is.
 *
 * @param {any} ctx - The plugin context.
 * @param {string} sessionId
 * @param {AbortSignal} [signal]
 * @returns {Promise<boolean>} Whether a compaction actually landed.
 */
export async function compactSession(ctx, sessionId, signal) {
  const compaction = getCompaction(ctx);
  if (compaction === undefined) return false;

  const agent = findAgent(ctx, sessionId);
  if (agent === undefined) return false;

  const before = agent.session?.surface?.replaceGeneration;
  try {
    await compaction.compactIfNeeded(agent, TRIGGER, signal);
  } catch (error) {
    ctx.logger?.warn?.(`turn-guard: compactIfNeeded failed (fail-open): ${describe(error)}`);
    return false;
  }

  const after = agent.session?.surface?.replaceGeneration;
  return typeof before === 'number' && typeof after === 'number' && after > before;
}
