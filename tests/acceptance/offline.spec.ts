// The window is a browser engine, and one of those fetches a spelling dictionary from a server at
// its first start, unasked. KrasiBeats needs no internet and asks it for nothing.
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, openWindow, test } from './fixture.ts';
import { sleep } from './stack.ts';

test('the window fetches nothing from the internet, not even a spelling dictionary', async ({
  stack,
}) => {
  const { page } = await openWindow(stack);
  // Typing is what wakes a spell checker.
  await page.keyboard.press('Control+k');
  await page.keyboard.type('drumz for teh gitar');
  await sleep(1500);
  const { languages, userData } = await stack.app!.evaluate(({ app, session }) => ({
    languages: session.defaultSession.getSpellCheckerLanguages(),
    userData: app.getPath('userData'),
  }));
  expect(languages).toEqual([]);
  // The folder is made either way; a dictionary in it was fetched.
  const folder = join(userData, 'Dictionaries');
  expect(existsSync(folder) ? readdirSync(folder) : []).toEqual([]);
});
