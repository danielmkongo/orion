import { describe, expect, it } from 'vitest';
import { commandState, readPayload, type SentCommand } from '../src/lib/commands';

const cmd = (status: SentCommand['status'], payload: unknown, name = 'speed'): SentCommand =>
  ({ _id: Math.random().toString(), name, payload, status, createdAt: '2026-01-01T00:00:00Z' });

describe('commands', () => {
  it('shows the last order that stands, not one that never arrived', () => {
    const s = commandState([cmd('failed', { speed: 90 }), cmd('timeout', { speed: 80 }), cmd('executed', { speed: 45 }), cmd('executed', { speed: 10 })], 'speed');
    expect(s).toMatchObject({ value: 45, confirmed: true });
    expect(s.last?.status).toBe('failed');
  });
  it('keeps "off" and "zero" apart from "unknown"', () => {
    expect(commandState([cmd('sent', { speed: false })], 'speed')).toMatchObject({ value: false, confirmed: false });
    expect(commandState([cmd('executed', { speed: 0 })], 'speed').value).toBe(0);
    expect(commandState([cmd('executed', { speed: 1 })], 'other')).toEqual({ value: undefined, confirmed: false, last: null });
  });
  it('refuses unreadable payloads instead of sending an empty one', () => {
    expect(() => readPayload('{"speed": 45')).toThrow('nothing was sent');
    expect(readPayload('{"speed":45}')).toEqual({ speed: 45 });
    expect(readPayload('45')).toEqual({ value: 45 });
    expect(readPayload(' ')).toEqual({});
  });
});
