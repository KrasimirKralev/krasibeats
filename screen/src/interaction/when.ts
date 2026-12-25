// Day and time, and the length of a song, as the lists of the song menu say them. Written by hand:
// the window is in English with a 24-hour clock whatever language the desktop speaks.

const DAYS = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
const MONTHS = 'JAN FEB MAR APR MAY JUN JUL AUG SEP OCT NOV DEC'.split(' ');

const two = (n: number) => String(n).padStart(2, '0');
const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() &&
  a.getMonth() === b.getMonth() &&
  a.getDate() === b.getDate();

/** "TODAY 14:32", "YESTERDAY 23:59", "SUN 18 JAN 09:05", "18 DEC 2025"; '' for no time at all. */
export function whenWords(at: number, now: number): string {
  if (!Number.isFinite(at)) return '';
  const d = new Date(at);
  const today = new Date(now);
  const clock = `${two(d.getHours())}:${two(d.getMinutes())}`;
  if (sameDay(d, today)) return `TODAY ${clock}`;
  // By the calendar, not by 24 hours: a day with a turn of the clocks has 23 or 25.
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  if (sameDay(d, yesterday)) return `YESTERDAY ${clock}`;
  const date = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
  return d.getFullYear() === today.getFullYear()
    ? `${DAYS[d.getDay()]} ${date} ${clock}`
    : `${date} ${d.getFullYear()}`;
}

/** "3:12", "1:02:03". */
export function lengthWords(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}
