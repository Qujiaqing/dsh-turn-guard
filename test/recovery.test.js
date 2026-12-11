/**
 * Tests for the recovery ladder, driven by a stub context and a stub compaction.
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
 * A stub agent that exposes the surface generation the recovery ladder reads.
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
      requestContext: () => ({ model: 'test-model' }),
    },
  };
  return agent;
}

const TURN_LIMIT_FAILURE = {
  message: 'API error (400): {"code":"session_turn_limit_exceeded","message":"reached 100 model turns"}',
};

describe('Recovery', () => {
  it('delegates when the failure is not a turn cap', async () => {
    const ctx = makeCtx();
    const recovery = new Recovery({
      ctx,
      forceCompaction: true,
      rotateIdentity: true,
      maxAttempts: 3,
      compact: async () => true,
      resetCount: () => {},
    });
    let delegated = false;
    const action = await recovery.handle(
      { agent: makeAgent('s1'), provider: 'p', failure: { message: 'boom' } },
      async () => {
        delegated = true;
        return undefined;
      },
    );
    assert.equal(action, undefined);
    assert.equal(delegated, true);
  });

  it('compacts first, then retries', async () => {
    const ctx = makeCtx();
    let compactions = 0;
    const recovery = new Recovery({
      ctx,
      forceCompaction: true,
      rotateIdentity: true,
      maxAttempts: 3,
      compact: async () => {
        compactions += 1;
        return true;
      },
      resetCount: () => {},
    });
    const action = await recovery.handle(
      { agent: makeAgent('s1'), provider: 'p', failure: TURN_LIMIT_FAILURE, step: 7 },
      async () => assert.fail('should not delegate'),
    );
    assert.deepEqual(action, { kind: 'retry' });
    assert.equal(compactions, 1);
    assert.match(ctx.warnings.join('\n'), /compacted the replayed region/);
  });

  it('rotates identity when nothing could be compacted', async () => {
    const ctx = makeCtx();
    const recovery = new Recovery({
      ctx,
      forceCompaction: true,
      rotateIdentity: true,
      maxAttempts: 3,
      compact: async () => false,
      resetCount: () => {},
    });
    const agent = makeAgent('s1');
    const action = await recovery.handle(
      { agent, provider: 'p', failure: TURN_LIMIT_FAILURE, step: 3 },
      async () => assert.fail('should not delegate'),
    );
    assert.deepEqual(action, { kind: 'retry' });
    assert.match(ctx.warnings.join('\n'), /rotating the conversation identity/);
  });

  it('rotates a second time when the cap lands again in the same turn', async () => {
    const ctx = makeCtx();
    const recovery = new Recovery({
      ctx,
      forceCompaction: false,
      rotateIdentity: true,
      maxAttempts: 3,
      compact: async () => false,
      resetCount: () => {},
    });
    const agent = makeAgent('s1');
    await recovery.handle({ agent, provider: 'p', failure: TURN_LIMIT_FAILURE, step: 1 }, async () => {});
    await recovery.handle({ agent, provider: 'p', failure: TURN_LIMIT_FAILURE, step: 2 }, async () => {});
    const identities = [...recovery.rotations.values()].map((entry) => entry.identity);
    assert.equal(identities.length, 1);
    assert.match(identities[0], /r2$/);
  });

  it('stops after maxAttempts and delegates the original failure', async () => {
    const ctx = makeCtx();
    const recovery = new Recovery({
      ctx,
      forceCompaction: false,
      rotateIdentity: true,
      maxAttempts: 2,
      compact: async () => false,
      resetCount: () => {},
    });
    const agent = makeAgent('s1');
    await recovery.handle({ agent, provider: 'p', failure: TURN_LIMIT_FAILURE, step: 1 }, async () => {});
    await recovery.handle({ agent, provider: 'p', failure: TURN_LIMIT_FAILURE, step: 2 }, async () => {});
    let delegated = false;
    const action = await recovery.handle(
      { agent, provider: 'p', failure: TURN_LIMIT_FAILURE, step: 3 },
      async () => {
        delegated = true;
        return undefined;
      },
    );
    assert.equal(action, undefined);
    assert.equal(delegated, true);
    assert.match(ctx.warnings.join('\n'), /recovery attempt\(s\) did not clear the cap/);
  });

  it('delegates when the turn was aborted', async () => {
    const ctx = makeCtx();
    const recovery = new Recovery({
      ctx,
      forceCompaction: true,
      rotateIdentity: true,
      maxAttempts: 3,
      compact: async () => assert.fail('must not compact an aborted turn'),
      resetCount: () => {},
    });
    const controller = new AbortController();
    controller.abort();
    let delegated = false;
    await recovery.handle(
      { agent: makeAgent('s1'), provider: 'p', failure: TURN_LIMIT_FAILURE, signal: controller.signal },
      async () => {
        delegated = true;
        return undefined;
      },
    );
    assert.equal(delegated, true);
  });

  it('resets its counter when a cap is hit', async () => {
    const ctx = makeCtx();
    /** @type {string[]} */
    const resets = [];
    const recovery = new Recovery({
      ctx,
      forceCompaction: false,
      rotateIdentity: true,
      maxAttempts: 3,
      compact: async () => false,
      resetCount: (sessionId) => resets.push(sessionId),
    });
    await recovery.handle(
      { agent: makeAgent('s9'), provider: 'p', failure: TURN_LIMIT_FAILURE, step: 1 },
      async () => {},
    );
    assert.deepEqual(resets, ['s9']);
  });
});

describe('Recovery.applyHeaders', () => {
  it('leaves headers untouched for an unrotated session', () => {
    const recovery = new Recovery({
      ctx: makeCtx(),
      forceCompaction: true,
      rotateIdentity: true,
      maxAttempts: 3,
      compact: async () => false,
      resetCount: () => {},
    });
    const original = new Headers({ 'x-test': '1' });
    assert.equal(recovery.applyHeaders({ sessionId: 's1', provider: 'p', model: 'm' }, original), original);
  });

  it('rewrites identity headers after a rotation', async () => {
    const recovery = new Recovery({
      ctx: makeCtx(),
      forceCompaction: false,
      rotateIdentity: true,
      maxAttempts: 3,
      compact: async () => false,
      resetCount: () => {},
    });
    const agent = makeAgent('s1');
    await recovery.handle(
      { agent, provider: 'p', failure: TURN_LIMIT_FAILURE, step: 1 },
      async () => {},
    );
    const headers = recovery.applyHeaders({ sessionId: 's1', provider: 'p', model: 'test-model' }, new Headers());
    assert.match(headers.get('session_id') ?? '', /^tlr[0-9a-f]{8}r1$/);
    assert.equal(headers.get('x-session-id'), headers.get('session_id'));
    assert.equal(headers.get('x-client-request-id'), headers.get('session_id'));
  });

  it('keeps the original headers when rotation fails to apply', () => {
    const recovery = new Recovery({
      ctx: makeCtx(),
      forceCompaction: false,
      rotateIdentity: true,
      maxAttempts: 3,
      compact: async () => false,
      resetCount: () => {},
    });
    const original = new Headers();
    assert.equal(recovery.applyHeaders({}, original), original);
  });
});
