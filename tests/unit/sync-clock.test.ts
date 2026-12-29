import { describe, expect, it } from 'vitest';
import { compareClock, observeClock, tickClock } from '../../src/core/sync/clock';
import type { Clock } from '../../src/shared/types';

const clock = (millis: number, counter: number, deviceId: string): Clock => [millis, counter, deviceId];

describe('sync clock', () => {
  it('orders by millis, then counter, then deviceId', () => {
    expect(compareClock(clock(100, 0, 'a'), clock(101, 0, 'a'))).toBeLessThan(0);
    expect(compareClock(clock(100, 0, 'a'), clock(100, 1, 'a'))).toBeLessThan(0);
    expect(compareClock(clock(100, 0, 'a'), clock(100, 0, 'b'))).toBeLessThan(0);
    expect(compareClock(clock(100, 0, 'b'), clock(100, 0, 'a'))).toBeGreaterThan(0);
    expect(compareClock(clock(100, 0, 'a'), clock(100, 0, 'a'))).toBe(0);
  });

  it('ticks past observed remote clocks even when the local wall clock is behind', () => {
    const seen = observeClock({ millis: 0, counter: 0 }, clock(5_000, 2, 'other'));
    expect(seen).toEqual({ millis: 5_000, counter: 2 });
    expect(tickClock(seen, 1_000, 'me')).toEqual({
      state: { millis: 5_000, counter: 3 },
      clock: [5_000, 3, 'me'],
    });
  });

  it('uses the current time and resets the counter when time moves forward', () => {
    const ticked = tickClock({ millis: 1_000, counter: 4 }, 2_000, 'me');
    expect(ticked).toEqual({
      state: { millis: 2_000, counter: 0 },
      clock: [2_000, 0, 'me'],
    });
  });

  it('bumps millis instead of overflowing when the counter is exhausted', () => {
    const ticked = tickClock({ millis: 100, counter: Number.MAX_SAFE_INTEGER }, 50, 'me');
    expect(ticked.clock).toEqual([101, 0, 'me']);
    expect(compareClock(ticked.clock, [100, Number.MAX_SAFE_INTEGER, 'zzz'])).toBeGreaterThan(0);
  });

  it('does not move the clock backwards when observing an older clock', () => {
    expect(observeClock({ millis: 5_000, counter: 2 }, clock(1_000, 99, 'old'))).toEqual({
      millis: 5_000,
      counter: 2,
    });
    expect(observeClock({ millis: 5_000, counter: 2 }, clock(5_000, 1, 'old'))).toEqual({
      millis: 5_000,
      counter: 2,
    });
    expect(observeClock({ millis: 5_000, counter: 2 }, clock(5_000, 7, 'old'))).toEqual({
      millis: 5_000,
      counter: 7,
    });
  });
});
