import { describe, expect, it } from 'vitest';

import { childTrace, formatTraceParent, newTraceParent, parseTraceParent } from './trace.js';

const PARENT = '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01';

describe('parseTraceParent', () => {
  it('reads the W3C example', () => {
    expect(parseTraceParent(PARENT)).toEqual({
      traceId: '4bf92f3577b34da6a3ce929d0e0e4736',
      spanId: '00f067aa0ba902b7',
      flags: '01',
    });
  });

  it('treats malformed or invalid values as no parent', () => {
    for (const bad of [
      null,
      undefined,
      '',
      '00-4BF92F3577B34DA6A3CE929D0E0E4736-00f067aa0ba902b7-01',
      'ff-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01',
      '00-00000000000000000000000000000000-00f067aa0ba902b7-01',
      '00-4bf92f3577b34da6a3ce929d0e0e4736-0000000000000000-01',
      '00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7',
    ]) {
      expect(parseTraceParent(bad), String(bad)).toBeUndefined();
    }
  });
});

describe('childTrace', () => {
  it('keeps the trace id and flags and draws a new span id', () => {
    const child = childTrace(PARENT);
    expect(child.traceId).toBe('4bf92f3577b34da6a3ce929d0e0e4736');
    expect(child.flags).toBe('01');
    expect(child.spanId).toMatch(/^[0-9a-f]{16}$/);
    expect(child.spanId).not.toBe('00f067aa0ba902b7');
    expect(parseTraceParent(formatTraceParent(child))).toEqual(child);
  });

  it('starts a sampled trace when there is no valid parent', () => {
    const root = childTrace(null);
    expect(root.traceId).toMatch(/^[0-9a-f]{32}$/);
    expect(root.flags).toBe('01');
    expect(childTrace('garbage').traceId).not.toBe(root.traceId);
  });
});

describe('newTraceParent', () => {
  it('formats a valid, sampled traceparent', () => {
    const value = newTraceParent();
    expect(parseTraceParent(value)?.flags).toBe('01');
    expect(newTraceParent()).not.toBe(value);
  });
});
