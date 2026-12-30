export interface RangeSource {
  body: AsyncIterable<Uint8Array>;
  close: () => void;
}

export interface ResilientRangeOptions {
  start: number;
  end: number;
  open: (start: number, end: number, signal: AbortSignal) => Promise<RangeSource>;
  stallMs?: number;
  maxConsecutiveFailures?: number;
}

export function parseByteRange(header: string | null, total: number): { start: number; end: number } | 'unsatisfiable' | null {
  const match = header?.trim().match(/^bytes=(\d*)-(\d*)$/);
  if (!match || (!match[1] && !match[2])) return null;
  if (!match[1]) {
    const suffix = Number(match[2]);
    return suffix > 0 ? { start: Math.max(0, total - suffix), end: total - 1 } : 'unsatisfiable';
  }
  const start = Number(match[1]);
  const end = match[2] ? Math.min(Number(match[2]), total - 1) : total - 1;
  if (match[2] && Number(match[2]) < start) return null;
  return start < total ? { start, end } : 'unsatisfiable';
}

/**
 * Streams the exact byte range, reopening the upstream at the last delivered byte when it
 * stalls or drops. The stall clock only runs while the client is asking for data, so a paused
 * player never counts as a stall.
 */
export function resilientRangeStream(options: ResilientRangeOptions): ReadableStream<Uint8Array> {
  const { start, end, open, stallMs = 4000, maxConsecutiveFailures = 6 } = options;
  let position = start;
  let failures = 0;
  let cancelled = false;
  let abort: AbortController | null = null;
  let source: RangeSource | null = null;
  let iterator: AsyncIterator<Uint8Array> | null = null;

  function drop() {
    abort?.abort();
    source?.close();
    abort = null;
    source = null;
    iterator = null;
  }

  async function withStallLimit<T>(work: Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('upstream stalled')), stallMs);
    });
    try {
      return await Promise.race([work, limit]);
    } finally {
      clearTimeout(timer);
    }
  }

  async function readNext(): Promise<Uint8Array> {
    if (!iterator) {
      const current = new AbortController();
      abort = current;
      const opening = open(position, end, current.signal);
      // An open that resolves after we gave up on it must not leak its connection.
      void opening.then((late) => { if (current.signal.aborted) late.close(); }, () => {});
      source = await withStallLimit(opening);
      iterator = source.body[Symbol.asyncIterator]();
    }
    const next = await withStallLimit(iterator.next());
    if (next.done) throw new Error('upstream ended early');
    return next.value;
  }

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (!cancelled) {
        try {
          const chunk = await readNext();
          if (cancelled) return;
          if (!chunk.byteLength) continue;
          const remaining = end - position + 1;
          const bytes = chunk.byteLength > remaining ? chunk.subarray(0, remaining) : chunk;
          position += bytes.byteLength;
          failures = 0;
          controller.enqueue(bytes);
          if (position > end) {
            drop();
            controller.close();
          }
          return;
        } catch (error) {
          drop();
          if (cancelled) return;
          failures += 1;
          if (failures >= maxConsecutiveFailures) {
            controller.error(error);
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, 100 * failures));
        }
      }
    },
    cancel() {
      cancelled = true;
      drop();
    },
  }, { highWaterMark: 1 });
}
