import { expect, test } from 'bun:test';
import { mapWithConcurrency } from '../src/lib/server/concurrency';

test('mapWithConcurrency preserves result order regardless of completion timing', async () => {
  const delays = [30, 10, 20];
  const results = await mapWithConcurrency(delays, 3, async (delay, index) => {
    await new Promise((resolve) => setTimeout(resolve, delay));
    return index;
  });
  expect(results).toEqual([0, 1, 2]);
});

test('mapWithConcurrency never runs more than `limit` workers at once', async () => {
  let current = 0;
  let max = 0;
  const items = Array.from({ length: 10 }, (_, index) => index);
  await mapWithConcurrency(items, 3, async () => {
    current += 1;
    max = Math.max(max, current);
    await new Promise((resolve) => setTimeout(resolve, 5));
    current -= 1;
  });
  expect(max).toBeLessThanOrEqual(3);
});

test('mapWithConcurrency propagates a worker rejection', async () => {
  await expect(mapWithConcurrency([1, 2, 3], 2, async (value) => {
    if (value === 2) throw new Error('boom');
    return value;
  })).rejects.toThrow('boom');
});
