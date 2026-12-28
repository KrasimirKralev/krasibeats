// Which YouTube video a text links to, and what fetches its sound. The window reads this file too:
// nothing of Node in here.

/** Not from the packages of the system: YouTube changes faster than they do. */
export const INSTALL_YTDLP = 'pipx install "yt-dlp[default]"';

/** What can go on an address: no blank, bracket or quote, nor what else a text puts beside it. */
const MORE = '[^\\s<>()[\\]{}"\'“”„«»‘’`|、。，]*';
const LINK = new RegExp(
  // Not in the middle of a word or of another address.
  '(?<![\\w.\\-/=@%&?#])(?:https?://)?' +
    '(?:youtu\\.be/|(?:(?:www|m|music)\\.)?youtube(?:-nocookie)?\\.com/' +
    `(?:watch/?\\?(?:${MORE}?[&;])?v=|(?:shorts|live|embed|v)/))` +
    // The number of a video has eleven signs, never more.
    `([\\w-]{11})(?![\\w-])${MORE}`,
  'i',
);
/** The marks that a sentence puts right behind a link. */
const MARKS = /[.,;:!?…*]+$/;

/** The first link to a YouTube video in a text, alone, or null: a phone often shares words with it. */
export const linkIn = (text: string): string | null =>
  LINK.exec(text)?.[0].replace(MARKS, '') ?? null;

/** The id of the video that link leads to. */
export const videoIn = (text: string): string | null => LINK.exec(text)?.[1] ?? null;
