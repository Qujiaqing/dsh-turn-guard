/**
 * Tests for the recovery ladder, driven by a stub context and a stub compaction.
 *
 * Covers both event shapes: `agent/request-finish` (DSH 0.4+, a FinishReason)
 * and the legacy `agent/request-error` (a bare failure).
 *
 * Run with: node --test test/
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Recovery } from '../src/lib/recovery.js';

/** A minimal context whose logger records warnings. */
function makeCtx() {
  /** @type {string[]} */
  const warnings = [];
  return {
    warnings,
    logger: { warn: (message) => warnings.push(message) },
  };
}

/**
 * A stub agent that exposes the surface generation the ladder reads.
 * @param {string} id
 */
function makeAgent(id) {
  const agent = {
    id,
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

/** A 400 turn-cap failure as the provider words it. */
const TURN_LIMIT_FAILURE = {
  message: 'API error (400): {"code":"session_turn_limit_exceeded","message":"reached 100 model turns"}',
  code: 'session_turn_limit_exceeded',
};

/** Build a 0.4+ `agent/request-finish` payload for a failed attempt. */
function finishPayload(agent, overrides = {}) {
  return {
    agent,
    turn: 1,
    step: 7,
    attemptId: 'attempt-1',
    config: { provider: 'xingchi', model: 'gpt-6.1-sol' },
    reason: { kind: 'error', failure: TURN_LIMIT_FAILURE },
    startTime: 0,
    endTime: 1,
    retryPolicy: undefined,
    signal: new AbortController().signal,
    ...overrides,
  };
}

/** Build a legacy `agent/request-error` payload for a failed attempt. */
function errorPayload(agent, overrides = {}) {
  return {
    agent,
    turn: 1,
    step: 7,
    provider: 'xingchi',
    failure: TURN_LIMIT_FAILURE,
    retryPolicy: undefined,
    signal: new AbortController().signal,
    ...overrides,
  };
}

/**
 * @param {object} [options]
 */
function makeRecovery({ ctx = makeCtx(), forceCompaction = true, rotateIdentity = true, maxAttempts = 3, compact = async () => false, resetCount = () => {} } = {}) {
  return new Recovery({ ctx, forceCompaction, rotateIdentity, maxAttempts, compact, resetCount });
}

describe('Recovery · agent/request-finish (DSH 0.4+)', () => {
  it('delegates when the attempt did not fail', async () => {
    const recovery = makeRecovery();
    let delegated = false;
    const action = await recovery.handleFinish(
      finishPayload(makeAgent('s1'), { reason: { kind: 'stop' } }),
      async () => {
        delegated = true;
        return undefined;
      },
    );
    assert.equal(action, undefined);
    assert.equal(delegated, true);
  });

  it('ignores max-tokens finishes', async () => {
    const recovery = makeRecovery();
    let delegated = false;
    await recovery.handleFinish(
      finishPayload(makeAgent('s1'), { reason: { kind: 'max-tokens', maxTokens: 32000 } }),
      async () => {
        delegated = true;
        return undefined;
      },
    );
    assert.equal(delegated, true);
  });

  it('compacts first, then retries', async () => {
    const ctx = makeCtx();
    let compactions = 0;
    const recovery = makeRecovery({
      ctx,
      compact: async () => {
        compactions += 1;
        return true;
      },
    });
    const action = await recovery.handleFinish(
      finishPayload(makeAgent('s1')),
      async () => assert.fail('should not delegate'),
    );
    assert.deepEqual(action, { kind: 'retry' });
    assert.equal(compactions, 1);
    assert.match(ctx.warnings.join('\n'), /compacted the replayed region/);
  });

  it('rotates identity when nothing could be compacted', async () => {
    const ctx = makeCtx();
    const recovery = makeRecovery({ ctx });
    const action = await recovery.handleFinish(
      finishPayload(makeAgent('s1')),
      async () => assert.fail('should not delegate'),
    );
    assert.deepEqual(action, { kind: 'retry' });
    assert.match(ctx.warnings.join('\n'), /rotating the conversation identity/);
  });

  it('also recovers an aborted attempt that carries a turn-cap failure', async () => {
    const recovery = makeRecovery();
    const action = await recovery.handleFinish(
      finishPayload(makeAgent('s1'), { reason: { kind: 'aborted', failure: TURN_LIMIT_FAILURE } }),
      async () => assert.fail('should not delegate'),
    );
    assert.deepEqual(action, { kind: 'retry' });
  });

  it('stops after maxAttempts and delegates the original failure', async () => {
    const ctx = makeCtx();
    const recovery = makeRecovery({ ctx, forceCompaction: false, maxAttempts: 2 });
    const agent = makeAgent('s1');
    await recovery.handleFinish(finishPayload(agent), async () => {});
    await recovery.handleFinish(finishPayload(agent), async () => {});
    let delegated = false;
    const action = await recovery.handleFinish(finishPayload(agent), async () => {
      delegated = true;
      return undefined;
    });
    assert.equal(action, undefined);
    assert.equal(delegated, true);
    assert.match(ctx.warnings.join('\n'), /recovery attempt\(s\) did not clear the cap/);
  });
});

describe('Recovery · agent/request-error (DSH <= 0.3)', () => {
  it('recovers the legacy payload shape', async () => {
    const recovery = makeRecovery();
    const action = await recovery.handleError(
      errorPayload(makeAgent('s1')),
      async () => assert.fail('should not delegate'),
    );
    assert.deepEqual(action, { kind: 'retry' });
  });

  it('delegates a non-turn-cap failure', async () => {
    const recovery = makeRecovery();
    let delegated = false;
    await recovery.handleError(
      errorPayload(makeAgent('s1'), { failure: { message: 'API error (524): timeout' } }),
      async () => {
        delegated = true;
        return undefined;
      },
    );
    assert.equal(delegated, true);
  });
});

describe('Recovery · shared behaviour', () => {
  it('delegates when the turn was aborted', async () => {
    const recovery = makeRecovery({ compact: async () => assert.fail('must not compact an aborted turn') });
    const controller = new AbortController();
    controller.abort();
    let delegated = false;
    await recovery.handleFinish(
      finishPayload(makeAgent('s1'), { signal: controller.signal }),
      async () => {
        delegated = true;
        return undefined;
      },
    );
    assert.equal(delegated, true);
  });

  it('resets its counter when a cap is hit', async () => {
    /** @type {string[]} */
    const resets = [];
    const recovery = makeRecovery({ resetCount: (sessionId) => resets.push(sessionId) });
    await recovery.handleFinish(finishPayload(makeAgent('s9')), async () => {});
    assert.deepEqual(resets, ['s9']);
  });

  it('gives a fresh budget after the turn stops', async () => {
    const recovery = makeRecovery({ maxAttempts: 1, forceCompaction: false });
    const agent = makeAgent('s1');
    await recovery.handleFinish(finishPayload(agent), async () => {});
    recovery.resetBudget(agent);
    const action = await recovery.handleFinish(finishPayload(agent), async () => {});
    assert.deepEqual(action, { kind: 'retry' });
  });

  it('never throws out of the ladder', async () => {
    const ctx = makeCtx();
    const recovery = makeRecovery({
      ctx,
      compact: async () => { throw new Error('compaction exploded'); },
    });
    // A throwing compaction is caught, logged, and treated as "nothing
    // compacted", so the ladder falls through to identity rotation.
    const action = await recovery.handleFinish(finishPayload(makeAgent('s1')), async () => {});
    assert.deepEqual(action, { kind: 'retry' });
    assert.match(ctx.warnings.join('\n'), /rotating the conversation identity/);
  });
});

describe('Recovery.applyHeaders', () => {
  it('leaves headers untouched for an unrotated session', () => {
    const recovery = makeRecovery();
    const original = new Headers({ 'x-test': '1' });
    assert.equal(recovery.applyHeaders({ sessionId: 's1', provider: 'p', model: 'm' }, original), original);
  });

  it('rewrites identity headers after a rotation', async () => {
    const recovery = makeRecovery();
    await recovery.handleFinish(finishPayload(makeAgent('s1')), async () => {});
    const headers = recovery.applyHeaders(
      { sessionId: 's1', provider: 'xingchi', model: 'gpt-6.1-sol' },
      new Headers(),
    );
    assert.match(headers.get('session_id') ?? '', /^tlr[0-9a-f]{8}r1$/);
    assert.equal(headers.get('x-session-id'), headers.get('session_id'));
    assert.equal(headers.get('x-client-request-id'), headers.get('session_id'));
  });

  it('keeps the original headers when rotation fails to apply', () => {
    const recovery = makeRecovery();
    const original = new Headers();
    assert.equal(recovery.applyHeaders({}, original), original);
  });
});
