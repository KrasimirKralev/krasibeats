import { describe, expect, it } from 'vitest';
import { lengthWords, whenWords } from './when.ts';

/** Local time, as the words are: the test says the same in every time zone. */
const at = (y: number, mo: number, d: number, h = 0, mi = 0) =>
  new Date(y, mo - 1, d, h, mi).getTime();
const NOW = at(2026, 1, 20, 15, 4);

describe('when something happened', () => {
  it('today and yesterday by name, the rest with their weekday and date', () => {
    expect(whenWords(at(2026, 1, 20, 14, 32), NOW)).toBe('TODAY 14:32');
    expect(whenWords(at(2026, 1, 20, 0, 0), NOW)).toBe('TODAY 00:00');
    expect(whenWords(at(2026, 1, 19, 23, 59), NOW)).toBe('YESTERDAY 23:59');
    expect(whenWords(at(2026, 1, 18, 9, 5), NOW)).toBe('SUN 18 JAN 09:05');
    expect(whenWords(at(2026, 1, 2, 9, 5), NOW)).toBe('FRI 2 JAN 09:05');
  });

  it('yesterday is the day before, also over the new year and the turn of the clocks', () => {
    expect(whenWords(at(2025, 12, 31, 23, 0), at(2026, 1, 1, 0, 5))).toBe('YESTERDAY 23:00');
    // Clocks went forward in the night in much of Europe: that day has 23 hours.
    expect(whenWords(at(2026, 3, 28, 1, 0), at(2026, 3, 29, 23, 30))).toBe('YESTERDAY 01:00');
    expect(whenWords(at(2026, 10, 24, 0, 30), at(2026, 10, 25, 23, 30))).toBe('YESTERDAY 00:30');
  });

  it('another year is named, and the hour goes', () => {
    expect(whenWords(at(2025, 12, 18, 9, 5), NOW)).toBe('18 DEC 2025');
    expect(whenWords(at(2024, 2, 29, 9, 5), NOW)).toBe('29 FEB 2024');
  });

  it('a clock that ran ahead reads as a plain date; no time at all reads as nothing', () => {
    expect(whenWords(at(2026, 1, 21, 9, 5), NOW)).toBe('WED 21 JAN 09:05');
    expect(whenWords(Number.NaN, NOW)).toBe('');
  });
});

describe('how long a song is', () => {
  it('in minutes and seconds, with hours only when there are some', () => {
    expect(lengthWords(0)).toBe('0:00');
    expect(lengthWords(7.6)).toBe('0:08');
    expect(lengthWords(192)).toBe('3:12');
    expect(lengthWords(59.7)).toBe('1:00');
    expect(lengthWords(3723)).toBe('1:02:03');
  });
});
