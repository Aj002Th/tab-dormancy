import type { Clock, ClockState } from '../../shared/types';

export const INITIAL_CLOCK_STATE: ClockState = { millis: 0, counter: 0 };

export function isClock(value: unknown): value is Clock {
  return (
    Array.isArray(value) &&
    value.length === 3 &&
    typeof value[0] === 'number' &&
    Number.isSafeInteger(value[0]) &&
    value[0] >= 0 &&
    typeof value[1] === 'number' &&
    Number.isSafeInteger(value[1]) &&
    value[1] >= 0 &&
    typeof value[2] === 'string' &&
    value[2].length > 0
  );
}

export function isClockState(value: unknown): value is ClockState {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const state = value as Record<string, unknown>;
  return (
    typeof state.millis === 'number' &&
    Number.isSafeInteger(state.millis) &&
    state.millis >= 0 &&
    typeof state.counter === 'number' &&
    Number.isSafeInteger(state.counter) &&
    state.counter >= 0
  );
}

export function compareClock(a: Clock, b: Clock): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  if (a[2] === b[2]) return 0;
  return a[2] < b[2] ? -1 : 1;
}

export function observeClock(state: ClockState, clock: Clock): ClockState {
  if (clock[0] > state.millis) return { millis: clock[0], counter: clock[1] };
  if (clock[0] === state.millis && clock[1] > state.counter) {
    return { millis: state.millis, counter: clock[1] };
  }
  return { ...state };
}

export function tickClock(state: ClockState, now: number, deviceId: string): { state: ClockState; clock: Clock } {
  if (now > state.millis) {
    const next = { millis: now, counter: 0 };
    return { state: next, clock: [next.millis, next.counter, deviceId] };
  }
  if (state.counter >= Number.MAX_SAFE_INTEGER) {
    if (state.millis >= Number.MAX_SAFE_INTEGER) throw new Error('Sync clock exhausted');
    const next = { millis: state.millis + 1, counter: 0 };
    return { state: next, clock: [next.millis, next.counter, deviceId] };
  }
  const next = { millis: state.millis, counter: state.counter + 1 };
  return { state: next, clock: [next.millis, next.counter, deviceId] };
}
