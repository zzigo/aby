import { describe, expect, it } from 'bun:test';
import { parseByteRange, resilientRangeStream } from '../src/lib/server/resilient-range';

const data = Uint8Array.from({ length: 1000 }, (_, i) => i % 251);

async function* chunks(from: number, to: number, stopAfter = Infinity, hang = false) {
  let sent = 0;
  for (let p = from; p <= to && sent < stopAfter; p += 64) {
    const chunk = data.subarray(p, Math.min(p + 64, to + 1));
    sent += chunk.byteLength;
    yield chunk;
  }
  if (hang) await new Promise(() => {});
}

describe('parseByteRange', () => {
  it('honours the full requested range', () => {
    expect(parseByteRange('bytes=0-1', 1000)).toEqual({ start: 0, end: 1 });
    expect(parseByteRange('bytes=0-99999999', 50_000_000)).toEqual({ start: 0, end: 49_999_999 });
    expect(parseByteRange('bytes=10-', 1000)).toEqual({ start: 10, end: 999 });
    expect(parseByteRange('bytes=-100', 1000)).toEqual({ start: 900, end: 999 });
    expect(parseByteRange('bytes=1000-', 1000)).toBe('unsatisfiable');
    expect(parseByteRange(null, 1000)).toBeNull();
  });
});

describe('resilientRangeStream', () => {
  it('resumes at the exact byte after a stall and after a dropped connection', async () => {
    const opened: number[] = [];
    const stream = resilientRangeStream({
      start: 5, end: 904, stallMs: 30,
      open: async (from, to) => {
        opened.push(from);
        const attempt = opened.length;
        return { body: attempt === 1 ? chunks(from, to, 128, true) : attempt === 2 ? chunks(from, to, 192) : chunks(from, to), close: () => {} };
      },
    });
    const out = new Uint8Array(await new Response(stream).arrayBuffer());
    expect(out).toEqual(data.slice(5, 905));
    expect(opened).toEqual([5, 133, 325]);
  });

  it('gives up after repeated failures', async () => {
    let attempts = 0;
    const stream = resilientRangeStream({
      start: 0, end: 10, maxConsecutiveFailures: 2,
      open: async () => { attempts += 1; throw new Error('down'); },
    });
    await expect(new Response(stream).arrayBuffer()).rejects.toThrow();
    expect(attempts).toBe(2);
  });

  it('closes the upstream when the player disconnects', async () => {
    let closed = 0;
    const stream = resilientRangeStream({ start: 0, end: 999, open: async (a, b) => ({ body: chunks(a, b), close: () => { closed += 1; } }) });
    const reader = stream.getReader();
    await reader.read();
    await reader.cancel();
    expect(closed).toBe(1);
  });
});
