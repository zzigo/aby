import { expect, test } from 'bun:test';
import { assertBrowsablePrefix } from '../src/lib/server/storage';

test('browsable prefixes must stay within ref/, mov/, or aby/', () => {
  expect(assertBrowsablePrefix('ref/20 late/Gavin Bryars')).toBe('ref/20 late/Gavin Bryars');
  expect(assertBrowsablePrefix('mov/some-film')).toBe('mov/some-film');
  expect(assertBrowsablePrefix('aby/aud/20L/boulez/Repons')).toBe('aby/aud/20L/boulez/Repons');
  expect(() => assertBrowsablePrefix('libros/scores')).toThrow();
  expect(() => assertBrowsablePrefix('aby/aud/../escape')).toThrow();
});
