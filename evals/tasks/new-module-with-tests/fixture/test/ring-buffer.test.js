import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { RingBuffer } from '../src/ring-buffer.js';

describe('RingBuffer', () => {
  it('keeps the most recent items', () => {
    const b = new RingBuffer(3);
    b.push(1).push(2).push(3).push(4);
    assert.deepEqual(b.toArray(), [2, 3, 4]);
    assert.equal(b.size, 3);
  });

  it('validates capacity', () => {
    assert.throws(() => new RingBuffer(0), RangeError);
  });
});
