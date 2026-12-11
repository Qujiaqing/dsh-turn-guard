/**
 * Unit tests for the identity helpers.
 * Run with: node --test test/
 */
import assert from 'node:assert/strict';
import { describe as describeTest, it } from 'node:test';

import {
  IDENTITY_HEADERS,
  describe,
  identityBase,
  isTurnLimitFailure,
  rotationKey,
} from '../src/lib/identity.js';

describeTest('identityBase', () => {
  it('is stable for the same session id', () => {
    assert.equal(identityBase('abc-123'), identityBase('abc-123'));
  });

  it('differs for different session ids', () => {
    assert.notEqual(identityBase('abc-123'), identityBase('abc-124'));
  });

  it('produces a header-safe token', () => {
    const token = identityBase('01a249e2-832a-7430-809f-2870acadfbe2');
    assert.match(token, /^tlr[0-9a-f]{8}$/);
  });
});

describeTest('IDENTITY_HEADERS', () => {
  it('is frozen', () => {
    assert.equal(Object.isFrozen(IDENTITY_HEADERS), true);
  });

  it('covers the identity headers providers read', () => {
    assert.deepEqual([...IDENTITY_HEADERS], ['session_id', 'x-session-id', 'x-client-request-id']);
  });
});

describeTest('isTurnLimitFailure', () => {
  it('recognises the canonical error code', () => {
    assert.equal(
      isTurnLimitFailure({ message: 'API error (400): {"code":"session_turn_limit_exceeded"}' }),
      true,
    );
  });

  it('recognises the English wording', () => {
    assert.equal(
      isTurnLimitFailure({ message: 'This conversation has reached 100 model turns.' }),
      true,
    );
  });

  it('recognises the Chinese wording', () => {
    assert.equal(isTurnLimitFailure({ message: '当前会话模型已回复 100 轮，达到上限。' }), true);
  });

  it('ignores unrelated failures', () => {
    assert.equal(isTurnLimitFailure({ message: 'API error (400): invalid_request_error' }), false);
    assert.equal(isTurnLimitFailure({ message: 'API error (524): timeout' }), false);
    assert.equal(isTurnLimitFailure({ message: '' }), false);
    assert.equal(isTurnLimitFailure(undefined), false);
  });
});

describeTest('rotationKey', () => {
  it('separates providers and models', () => {
    const a = rotationKey('s1', 'p1', 'm1');
    const b = rotationKey('s1', 'p1', 'm2');
    const c = rotationKey('s1', 'p2', 'm1');
    assert.notEqual(a, b);
    assert.notEqual(a, c);
    assert.equal(a, rotationKey('s1', 'p1', 'm1'));
  });
});

describeTest('describe', () => {
  it('renders an Error as its message', () => {
    assert.equal(describe(new Error('boom')), 'boom');
  });

  it('renders a non-Error value', () => {
    assert.equal(describe(42), '42');
  });
});
