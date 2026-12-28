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
 * Compact the replayed region of one agent's session.
 *
 * A compaction is a transaction on the session log: it appends
 * `compaction/start`, awaits the summarization model call, then appends
 * `compaction/end`. The log only stays readable while that bracket is closed
 * before the owning turn ends — a `turn/end` appended inside an open bracket
 * is rejected by the reader ("turn/end crosses an open compaction").
 *
 * So the call must be awaited, and it must run where no turn boundary can be
 * appended while it is in flight. The step boundary (`agent/pre-step`) is that
 * place inside a turn: the agent loop awaits the handler before it appends
 * `step/start`, and it appends `turn/end` only after the whole step chain
 * has finished. Starting the compaction anywhere else and not awaiting it
 * lets the bracket outlive the step, and the turn then ends inside it.
 *
 * Compaction is only counted as successful when the surface replacement
 * generation advanced; otherwise the service found nothing safe to compact
 * and the caller's count must stay where it is.
 *
 * @param {any} ctx - The plugin context.
 * @param {any} agent - The agent that owns the session to compact.
 * @param {AbortSignal} [signal]
 * @returns {Promise<boolean>} Whether a compaction actually landed.
 */
export async function compactAgent(ctx, agent, signal) {
  const compaction = getCompaction(ctx);
  if (compaction === undefined) return false;
  if (agent?.session === undefined) return false;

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

/**
 * Ask the compaction service to shrink the replayed region of a session.
 *
 * @param {any} ctx - The plugin context.
 * @param {string} sessionId
 * @param {AbortSignal} [signal]
 * @returns {Promise<boolean>} Whether a compaction actually landed.
 */
export async function compactSession(ctx, sessionId, signal) {
  const agent = findAgent(ctx, sessionId);
  if (agent === undefined) return false;
  return compactAgent(ctx, agent, signal);
}
