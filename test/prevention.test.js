/**
 * Regression tests for the prevention path.
 *
 * The bug these tests pin down: the guard used to fire a pre-emptive
 * compaction from the `llm/stream` waterfall, detached from the turn. The
 * compaction then ran while the agent loop was between `step/start` and
 * `step/end`, and the turn could end before the compaction's
 * `compaction/start` … `compaction/end` bracket had closed. The session log
 * was then unreadable ("turn/end crosses an open compaction").
 *
 * Run with: node --test test/
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { apply, countsTowardTurnCap } from '../src/index.js';
import { TurnCounter } from '../src/lib/counter.js';

/**
 * A Cordis-like context that records the listeners the plugin installs and
 * lets a test fire them.
 *
 * @param {object} [options]
 * @param {any} [options.compaction] - The compaction service stub.
 * @param {any[]} [options.agents] - The agents the `agents` service lists.
 */
function makeCtx({ compaction, agents = [] } = {}) {
  /** @type {Map<string, Function[]>} */
  const listeners = new Map();
  /** @type {string[]} */
  const warnings = [];
  const ctx = {
    warnings,
    listeners,
    logger: { warn: (message) => warnings.push(message) },
    get: (name) => {
      if (name === 'compaction') return compaction;
      if (name === 'agents') {
        return {
          list: () => agents,
          get: (id) => agents.find((agent) => agent.session?.id === id),
        };
      }
      return undefined;
    },
    on: (name, handler) => {
      const list = listeners.get(name) ?? [];
      list.push(handler);
      listeners.set(name, list);
    },
  };
  return ctx;
}

/**
 * Fire one event at every listener registered for it.
 *
 * @param {any} ctx
 * @param {string} name
 * @param {any} payload
 * @param {any} next
 */
async function fire(ctx, name, payload, next = async () => undefined) {
  const handlers = ctx.listeners.get(name) ?? [];
  let index = -1;
  const run = async () => {
    index += 1;
    if (index < handlers.length) return handlers[index](payload, run);
    return next();
  };
  return run();
}

/**
 * An agent stub whose surface generation advances when a compaction lands.
 *
 * @param {string} id
 */
function makeAgent(id) {
  const agent = {
    session: {
      id,
      _generation: 0,
      get surface() {
        return { replaceGeneration: agent.session._generation };
      },
    },
  };
  return agent;
}

/**
 * A compaction service stub that records the calls it receives.
 *
 * @param {object} [options]
 * @param {boolean} [options.advance=true] - Whether a call advances the surface generation.
 */
function makeCompaction({ advance = true } = {}) {
  /** @type {any[]} */
  const calls = [];
  return {
    calls,
    async compactIfNeeded(agent, trigger, signal) {
      calls.push({ agent, trigger, signal });
      if (advance) agent.session._generation += 1;
      return null;
    },
  };
}

describe('countsTowardTurnCap', () => {
  it('counts an ordinary conversation request', () => {
    assert.equal(countsTowardTurnCap({ sessionId: 's1' }), true);
  });

  it('does not count an auxiliary request such as a compaction summary', () => {
    assert.equal(countsTowardTurnCap({ sessionId: 's1', purpose: 'compaction' }), false);
    assert.equal(countsTowardTurnCap({ sessionId: 's1', purpose: 'session-title' }), false);
    assert.equal(countsTowardTurnCap({ sessionId: 's1', purpose: 'timeline-report' }), false);
  });
});

describe('TurnCounter.pendingCompaction', () => {
  it('starts empty', () => {
    assert.equal(new TurnCounter().pendingCompaction.size, 0);
  });

  it('is dropped when the count is reset', () => {
    const counter = new TurnCounter();
    counter.pendingCompaction.add('s1');
    counter.reset('s1');
    assert.equal(counter.pendingCompaction.has('s1'), false);
  });

  it('is dropped when the session is forgotten', () => {
    const counter = new TurnCounter();
    counter.pendingCompaction.add('s1');
    counter.forget('s1');
    assert.equal(counter.pendingCompaction.has('s1'), false);
  });

  it('is dropped when all state is cleared', () => {
    const counter = new TurnCounter();
    counter.pendingCompaction.add('s1');
    counter.clear();
    assert.equal(counter.pendingCompaction.size, 0);
  });
});

describe('prevention', () => {
  it('does not compact from the model-call waterfall', async () => {
    const agent = makeAgent('s1');
    const compaction = makeCompaction();
    const ctx = makeCtx({ compaction, agents: [agent] });
    apply(ctx, { softLimit: 1, hardLimit: 2, autoCompact: true });

    // Three conversation calls cross the hard limit.
    for (let i = 0; i < 3; i += 1) {
      await fire(ctx, 'llm/stream', { sessionId: 's1' }, async () => undefined);
    }

    // Nothing ran yet: the compaction must not start inside a step.
    assert.equal(compaction.calls.length, 0);
  });

  it('compacts at the step boundary and awaits the compaction', async () => {
    const agent = makeAgent('s1');
    const compaction = makeCompaction();
    const ctx = makeCtx({ compaction, agents: [agent] });
    apply(ctx, { softLimit: 1, hardLimit: 2, autoCompact: true });

    for (let i = 0; i < 3; i += 1) {
      await fire(ctx, 'llm/stream', { sessionId: 's1' }, async () => undefined);
    }

    let delegated = false;
    await fire(ctx, 'agent/pre-step', { agent, signal: undefined }, async () => {
      delegated = true;
      return undefined;
    });

    assert.equal(compaction.calls.length, 1);
    assert.equal(compaction.calls[0].agent, agent);
    assert.equal(compaction.calls[0].trigger, 'context-overflow');
    // The step boundary must delegate only after the compaction closed.
    assert.equal(delegated, true);
    assert.match(ctx.warnings.join('\n'), /compacted session s1 pre-emptively/);
  });

  it('never leaves a compaction open across the step boundary', async () => {
    // The regression this test pins down: a compaction that is still open
    // when the turn ends corrupts the session log. Here the compaction
    // resolves only after the step boundary handler returned, which would
    // reproduce the corruption if the handler did not await it.
    const agent = makeAgent('s1');
    /** @type {any[]} */
    const calls = [];
    const compaction = {
      calls,
      async compactIfNeeded(agentRef) {
        calls.push({ agent: agentRef, open: true });
        await new Promise((resolve) => setTimeout(resolve, 5));
        agentRef.session._generation += 1;
        calls[0].open = false;
        return null;
      },
    };
    const ctx = makeCtx({ compaction, agents: [agent] });
    apply(ctx, { softLimit: 1, hardLimit: 2, autoCompact: true });

    for (let i = 0; i < 3; i += 1) {
      await fire(ctx, 'llm/stream', { sessionId: 's1' }, async () => undefined);
    }

    await fire(ctx, 'agent/pre-step', { agent, signal: undefined }, async () => undefined);

    // The bracket is closed by the time the step boundary returns.
    assert.equal(calls.length, 1);
    assert.equal(calls[0].open, false);
  });

  it('does not count the compaction summary against the limit', async () => {
    const agent = makeAgent('s1');
    const compaction = makeCompaction();
    const ctx = makeCtx({ compaction, agents: [agent] });
    apply(ctx, { softLimit: 1, hardLimit: 2, autoCompact: true });

    await fire(ctx, 'llm/stream', { sessionId: 's1' }, async () => undefined);
    // The compaction summarizer's own request declares `purpose: 'compaction'`.
    await fire(ctx, 'llm/stream', { sessionId: 's1', purpose: 'compaction' }, async () => undefined);
    await fire(ctx, 'llm/stream', { sessionId: 's1' }, async () => undefined);

    // Two conversation calls, so the hard limit of 2 is reached exactly once.
    await fire(ctx, 'agent/pre-step', { agent, signal: undefined }, async () => undefined);
    assert.equal(compaction.calls.length, 1);
  });

  it('does not compact when the profile has no compaction service', async () => {
    const agent = makeAgent('s1');
    const ctx = makeCtx({ compaction: undefined, agents: [agent] });
    apply(ctx, { softLimit: 1, hardLimit: 2, autoCompact: true });

    for (let i = 0; i < 3; i += 1) {
      await fire(ctx, 'llm/stream', { sessionId: 's1' }, async () => undefined);
    }

    let delegated = false;
    await fire(ctx, 'agent/pre-step', { agent, signal: undefined }, async () => {
      delegated = true;
      return undefined;
    });
    assert.equal(delegated, true);
  });

  it('keeps the step flowing when the compaction fails', async () => {
    const agent = makeAgent('s1');
    const compaction = {
      calls: [],
      async compactIfNeeded() {
        compaction.calls.push({});
        throw new Error('compaction exploded');
      },
    };
    const ctx = makeCtx({ compaction, agents: [agent] });
    apply(ctx, { softLimit: 1, hardLimit: 2, autoCompact: true });

    for (let i = 0; i < 3; i += 1) {
      await fire(ctx, 'llm/stream', { sessionId: 's1' }, async () => undefined);
    }

    let delegated = false;
    await fire(ctx, 'agent/pre-step', { agent, signal: undefined }, async () => {
      delegated = true;
      return undefined;
    });
    assert.equal(delegated, true);
    assert.match(ctx.warnings.join('\n'), /fail-open/);
  });

  it('compacts at most once per throttle window', async () => {
    const agent = makeAgent('s1');
    const compaction = makeCompaction();
    const ctx = makeCtx({ compaction, agents: [agent] });
    apply(ctx, { softLimit: 1, hardLimit: 2, autoCompact: true });

    for (let i = 0; i < 3; i += 1) {
      await fire(ctx, 'llm/stream', { sessionId: 's1' }, async () => undefined);
    }
    await fire(ctx, 'agent/pre-step', { agent, signal: undefined }, async () => undefined);
    assert.equal(compaction.calls.length, 1);

    // A successful compaction resets the count, so the next calls must
    // cross the hard limit again before another compaction is scheduled.
    for (let i = 0; i < 3; i += 1) {
      await fire(ctx, 'llm/stream', { sessionId: 's1' }, async () => undefined);
    }
    await fire(ctx, 'agent/pre-step', { agent, signal: undefined }, async () => undefined);
    assert.equal(compaction.calls.length, 2);
  });

  it('skips the compaction when the turn was aborted', async () => {
    const agent = makeAgent('s1');
    const compaction = makeCompaction();
    const ctx = makeCtx({ compaction, agents: [agent] });
    apply(ctx, { softLimit: 1, hardLimit: 2, autoCompact: true });

    for (let i = 0; i < 3; i += 1) {
      await fire(ctx, 'llm/stream', { sessionId: 's1' }, async () => undefined);
    }

    const controller = new AbortController();
    controller.abort();
    await fire(ctx, 'agent/pre-step', { agent, signal: controller.signal }, async () => undefined);
    assert.equal(compaction.calls.length, 0);
  });
});
