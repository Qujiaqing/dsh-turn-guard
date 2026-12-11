/**
 * Unit tests for the per-session turn counter.
 * Run with: node --test test/
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { TurnCounter } from '../src/lib/counter.js';

describe('TurnCounter', () => {
  it('starts every session at zero', () => {
    const counter = new TurnCounter();
    assert.equal(counter.get('s1'), 0);
  });

  it('increments independently per session', () => {
    const counter = new TurnCounter();
    counter.bump('s1');
    counter.bump('s1');
    counter.bump('s2');
    assert.equal(counter.get('s1'), 2);
    assert.equal(counter.get('s2'), 1);
  });

  it('returns the new count from bump', () => {
    const counter = new TurnCounter();
    assert.equal(counter.bump('s1'), 1);
    assert.equal(counter.bump('s1'), 2);
  });

  it('resets a session to zero', () => {
    const counter = new TurnCounter();
    counter.bump('s1');
    counter.bump('s1');
    counter.reset('s1');
    assert.equal(counter.get('s1'), 0);
  });

  it('throttles warnings by default window', () => {
    const counter = new TurnCounter({ warnThrottleMs: 1000 });
    assert.equal(counter.canWarn('s1', 5000), true);
    counter.markWarned('s1', 5000);
    assert.equal(counter.canWarn('s1', 5500), false);
    assert.equal(counter.canWarn('s1', 6001), true);
  });

  it('throttles compactions independently from warnings', () => {
    const counter = new TurnCounter({ warnThrottleMs: 1000, compactThrottleMs: 30000 });
    counter.markWarned('s1', 5000);
    // A warning must not arm the compaction throttle.
    assert.equal(counter.canCompact('s1', 5000), true);
    counter.markCompacted('s1', 5000);
    // Inside the window, and at its exact edge, compaction stays throttled.
    assert.equal(counter.canCompact('s1', 20000), false);
    assert.equal(counter.canCompact('s1', 34999), false);
    assert.equal(counter.canCompact('s1', 35000), true);
  });

  it('drops all state for one session', () => {
    const counter = new TurnCounter({ warnThrottleMs: 1000, compactThrottleMs: 1000 });
    counter.bump('s1');
    counter.markWarned('s1', 1000);
    counter.markCompacted('s1', 1000);
    counter.forget('s1');
    assert.equal(counter.get('s1'), 0);
    assert.equal(counter.canWarn('s1', 5000), true);
    assert.equal(counter.canCompact('s1', 5000), true);
  });

  it('clears every session', () => {
    const counter = new TurnCounter();
    counter.bump('s1');
    counter.bump('s2');
    counter.clear();
    assert.equal(counter.get('s1'), 0);
    assert.equal(counter.get('s2'), 0);
  });
});