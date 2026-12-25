import { beatX, drag, expect, laneY, midWordBreaks, openApp, test } from './helpers.ts';

test('two styles, Cream and Night: the switch changes the look and survives a reload', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const styles = page.getByRole('group', { name: 'Style' });
  await expect(styles.getByRole('button')).toHaveText(['CREAM', 'NIGHT']);
  await expect(page.locator('body')).toHaveClass(/style-cream/);
  const lanes = () => page.locator('.arr').evaluate((el) => getComputedStyle(el).backgroundColor);
  const cream = await lanes();
  await styles.getByRole('button', { name: 'NIGHT' }).click();
  await expect(page.locator('body')).toHaveClass(/style-night/);
  await expect(styles.getByRole('button', { name: 'NIGHT' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  expect(await lanes()).not.toBe(cream);
  await page.reload();
  await expect(page.locator('body')).toHaveClass(/style-night/);
  await styles.getByRole('button', { name: 'CREAM' }).click();
  await expect(page.locator('body')).toHaveClass(/style-cream/);
  expect(await lanes()).toBe(cream);
  expect(core.edits()).toEqual([]);
});

test('a window that still has the removed Paper style saved opens in Cream', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.evaluate(() => localStorage.setItem('kb.style', 'paper'));
  await page.reload();
  await expect(page.locator('.arr')).toBeVisible();
  await expect(page.locator('body')).toHaveClass(/style-cream/);
  await expect(page.locator('body')).not.toHaveClass(/style-paper/);
  await expect(page.getByRole('group', { name: 'Style' }).getByRole('button')).toHaveText([
    'CREAM',
    'NIGHT',
  ]);
});

test.describe('at 1280×720', () => {
  test.use({ viewport: { width: 1280, height: 720 } });
  test('everything fits without page scrollbars', async ({ page, core }) => {
    await openApp(page, core);
    const size = await page.evaluate(() => ({
      w: document.documentElement.scrollWidth,
      h: document.documentElement.scrollHeight,
    }));
    expect(size.w).toBeLessThanOrEqual(1280);
    expect(size.h).toBeLessThanOrEqual(720);
    for (const loc of [
      page.getByRole('button', { name: 'Agent (Ctrl+K)' }),
      page.locator('.t-saved'),
      page.getByRole('group', { name: 'MASTER channel' }),
      page.locator('.status .styles'),
      page.locator('.hd').first(),
    ]) {
      const b = await loc.boundingBox();
      expect(b, String(loc)).not.toBeNull();
      if (!b) continue;
      expect(b.x).toBeGreaterThanOrEqual(0);
      expect(b.x + b.width).toBeLessThanOrEqual(1280);
      expect(b.y + b.height).toBeLessThanOrEqual(720);
    }
  });
});

test('banners: core gone and back, the interface unplugged, autosave failed', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const banners = page.locator('.banners');
  await expect(banners.getByRole('alert')).toHaveCount(0);

  core.refuseEvents(true);
  core.dropEvents();
  await expect(banners).toContainText('Core disconnected');
  core.refuseEvents(false);
  await expect(banners).not.toContainText('Core disconnected', { timeout: 8000 });

  const device = 'Acme Box';
  core.emit('engine', { connected: true, deviceOk: false, message: 'device gone', device });
  await expect(banners).toContainText('Audio interface unplugged');
  await expect(banners).toContainText('Acme Box: plug it back in');
  await expect(page.locator('.status')).toContainText('ACME BOX · UNPLUGGED');
  core.emit('engine', { connected: true, deviceOk: true, message: '', device });
  await expect(banners).not.toContainText('unplugged');
  await expect(page.locator('.status')).toContainText('ACME BOX · OK');

  core.emit('saved', { at: Date.now(), ok: false, error: 'disk full' });
  await expect(banners).toContainText('Not saved');
  await expect(banners).toContainText('disk full');
  await expect(page.locator('.t-saved')).toContainText('NOT SAVED');
  core.emit('saved', { at: Date.now(), ok: true });
  await expect(page.locator('.t-saved')).toHaveText('SAVED');
  await expect(banners).not.toContainText('Not saved');
});

test('a song that did not open as saved: the banner says what happened until OK', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  const banners = page.locator('.banners');
  const notice =
    'Could not open "My Song": song.json is damaged. Opened its last saved version ' +
    '(versions/song-20261220-185530.json); the damaged file is kept as ' +
    'song.damaged-20261220-190000.json.';
  core.emit('hello', { rev: core.rev, engine: { connected: true, deviceOk: true }, notice });
  const banner = banners
    .getByRole('alert')
    .filter({ hasText: 'song.damaged-20261220-190000.json' });
  await expect(banner).toContainText('File problem');
  await expect(banner).toContainText('versions/song-20261220-185530.json');
  // The banner's own words keep the banner's look: the undo notice's green edge and padding are
  // a toast's, and both once shared the class name `notice`.
  const words = banner.locator('.lbl');
  await expect(words).toHaveCSS('border-left-width', '0px');
  await expect(words).toHaveCSS('padding-left', '0px');
  await banner.getByRole('button', { name: 'OK, close this notice' }).click();
  await expect(banners.getByRole('alert')).toHaveCount(0);
  // The same notice again (a reconnect's hello) stays closed.
  core.emit('hello', { rev: core.rev, engine: { connected: true, deviceOk: true }, notice });
  await page.waitForTimeout(200);
  await expect(banners.getByRole('alert')).toHaveCount(0);
});

test('song menu: rename, open another song, new song', async ({ page, core }) => {
  const peaks: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/api/peaks')) peaks.push(new URL(r.url()).searchParams.get('file') ?? '');
  });
  await openApp(page, core);
  const name = page.locator('.songname');
  await expect.poll(() => peaks.length).toBeGreaterThan(0);
  const firstLoad = [...peaks];
  await expect(name).toContainText('GUITAR-TEST');
  await name.click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const field = page.getByRole('textbox', { name: 'Song name' });
  await expect(field).toHaveValue('Guitar-Test');
  await field.fill('Night Riff');
  await field.press('Enter');
  expect((await core.waitFor('song.rename')).args).toEqual({ name: 'Night Riff' });
  await expect(name).toContainText('NIGHT RIFF');

  await name.click();
  await page.getByRole('menuitem', { name: 'Open song' }).click();
  await page.getByRole('menuitem', { name: 'Second Song' }).click();
  expect((await core.waitFor('song.open')).args).toEqual({
    path: '/home/test/Music/KrasiBeats/Second Song',
  });
  await expect(name).toContainText('SECOND SONG');
  await expect(page.locator('.hd')).toHaveCount(5);
  // A song just opened has nothing unsaved; no `saved` event follows it.
  await expect(page.locator('.t-saved')).toHaveText('SAVED');
  // Same file names in another song folder are other recordings: their waveforms load again.
  await expect.poll(() => peaks.length).toBeGreaterThanOrEqual(firstLoad.length * 2);
  expect(peaks.slice(firstLoad.length).sort()).toEqual(firstLoad.sort());

  await name.click();
  await page.getByRole('menuitem', { name: 'New song' }).click();
  await page.getByRole('textbox', { name: 'New song name' }).fill('Fresh');
  await page.getByRole('textbox', { name: 'New song name' }).press('Enter');
  expect((await core.waitFor('song.new')).args).toEqual({ name: 'Fresh' });
  await expect(name).toContainText('FRESH');
  await expect(page.locator('.hd')).toHaveCount(0);
  await expect(page.locator('.t-saved')).toHaveText('SAVED');
  await expect(page.locator('.mixer')).toBeVisible();
});

test('export MP3 shows the file and SHOW IN FOLDER asks the shell', async ({ page, core }) => {
  await page.addInitScript(() => {
    (window as unknown as { kbShell: unknown }).kbShell = {
      showItem: (p: string) => ((window as unknown as { shown: string }).shown = p),
    };
  });
  await openApp(page, core);
  await page.locator('.songname').click();
  // The fixture's loop is on, bars 31-32: that is what goes out.
  await expect(page.getByRole('menuitem', { name: 'Export MP3' })).toContainText(
    'the loop (bars 31–32)',
  );
  await page.getByRole('menuitem', { name: 'Export MP3' }).click();
  await expect(page.getByText('EXPORTING MP3… (the loop (bars 31–32))')).toBeVisible();
  const file = '/home/test/Music/KrasiBeats/Guitar-Test/exports/Guitar-Test-2026-01-15.mp3';
  await expect(page.getByText(`Saved: ${file}`)).toBeVisible();
  await page.getByRole('button', { name: 'Show in folder' }).click();
  expect(await page.evaluate(() => (window as unknown as { shown: string }).shown)).toBe(file);
  expect((await core.waitFor('export.mp3')).args).toEqual({ start: 120, end: 128 });
});

test.describe('two songs with one name', () => {
  const DIR = '/home/test/Music/KrasiBeats';
  const at = new Date().toISOString();
  test.use({
    coreOptions: {
      songDir: `${DIR}/Riff 2`,
      songs: [
        { name: 'Riff', path: `${DIR}/Riff 2`, modified: at },
        { name: 'Riff', path: `${DIR}/Riff`, modified: at },
        { name: 'Guitar-Test', path: `${DIR}/Guitar-Test`, modified: at },
      ],
    },
  });

  test('OPEN SONG marks the open one by its folder and tells the two apart', async ({
    page,
    core,
  }) => {
    // The second NEW SONG "Riff" made the folder "Riff 2"; the song is still called Riff.
    core.song.name = 'Riff';
    await openApp(page, core);
    await page.locator('.songname').click();
    await page.getByRole('menuitem', { name: 'Open song' }).click();
    const rows = page.getByRole('menuitem');
    await expect(rows).toHaveCount(3);
    // One row is the open song: the one in its folder, not every song of that name.
    await expect(page.locator('.menu .item.hot')).toHaveCount(1);
    await expect(rows.nth(0)).toHaveClass(/hot/);
    // The two Riffs say which folder each is; a name that is unique stays as it was.
    const texts = await rows.allInnerTexts();
    expect(texts[0]).not.toBe(texts[1]);
    await expect(rows.nth(0)).toContainText(/Riff 2$/i);
    await expect(rows.nth(1)).toContainText(/folder Riff$/i);
    await expect(rows.nth(2)).toHaveText('Guitar-Test');
    await rows.nth(1).click();
    expect((await core.waitFor('song.open')).args).toEqual({ path: `${DIR}/Riff` });
  });
});

const EXPORTED = '/home/test/Music/KrasiBeats/Guitar-Test/exports/Guitar-Test-2026-01-15.mp3';

test('an export that ends with the menu closed says so in a toast, with the file', async ({
  page,
  core,
}) => {
  await page.addInitScript(() => {
    (window as unknown as { kbShell: unknown }).kbShell = {
      showItem: (p: string) => ((window as unknown as { shown: string }).shown = p),
    };
  });
  await openApp(page, core);
  core.holdExport(true);
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Export MP3' }).click();
  await expect(page.getByText('EXPORTING MP3… (the loop (bars 31–32))')).toBeVisible();
  await core.waitFor('export.mp3');
  // The menu is closed while it renders (Esc or a click elsewhere) and the work goes on.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  core.holdExport(false);
  const toast = page.locator('.toast').filter({ hasText: 'MP3 saved' });
  await expect(toast).toContainText(`MP3 saved: ${EXPORTED}`);
  await toast.getByRole('button', { name: 'Show in folder' }).click();
  expect(await page.evaluate(() => (window as unknown as { shown: string }).shown)).toBe(EXPORTED);
  // The menu opened afterwards is the plain one, EXPORT ready for the next.
  await page.locator('.songname').click();
  await expect(page.getByRole('menuitem', { name: 'Export MP3' })).toBeVisible();
  expect(core.commands.filter((c) => c.name === 'export.mp3')).toHaveLength(1);
});

test('while an export runs the reopened menu says so and EXPORT cannot start a second', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  core.holdExport(true);
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Export MP3' }).click();
  await core.waitFor('export.mp3');
  await page.keyboard.press('Escape');
  await page.locator('.songname').click();
  await expect(page.getByRole('menuitem', { name: 'New song' })).toBeVisible();
  // The plain menu, with the export's row saying it runs (a click on it does nothing).
  const busy = page.getByRole('status').filter({ hasText: 'Exporting MP3' });
  await expect(busy).toHaveText('Exporting MP3… · the loop (bars 31–32)');
  await expect(page.getByRole('menuitem', { name: 'Export MP3' })).toHaveCount(0);
  await busy.click();
  await page.waitForTimeout(200);
  expect(core.commands.filter((c) => c.name === 'export.mp3')).toHaveLength(1);
  // It ends while the menu shows the list: the toast says it; nothing says it failed.
  core.holdExport(false);
  await expect(page.locator('.toast')).toContainText(`MP3 saved: ${EXPORTED}`);
  await expect(page.getByText('The export did not finish.')).toHaveCount(0);
  await expect(page.getByRole('menuitem', { name: 'Export MP3' })).toBeVisible();
});

test('the export lines wrap between words and path parts, never mid-word', async ({
  page,
  core,
}) => {
  core.song.session.loop.on = false;
  await openApp(page, core);
  core.holdExport(true);
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Export MP3' }).click();
  // It was broken in the middle of a word: "EXPORTING MP3… (the whole s / ong)".
  const busy = page.getByText('EXPORTING MP3… (the whole song)');
  await expect(busy).toBeVisible();
  const whileBusy = await midWordBreaks(busy);
  core.holdExport(false);
  // The full path stays the line's text (the acceptance specs read it), wrapped at its slashes.
  const saved = page.getByText(`Saved: ${EXPORTED}`);
  await expect(saved).toBeVisible();
  const lines = await saved.evaluate((el) => Math.round(el.getBoundingClientRect().height / 16));
  expect(lines).toBeGreaterThan(1);
  expect({ busy: whileBusy, saved: await midWordBreaks(saved) }).toEqual({ busy: [], saved: [] });
});

const OLD_PROJECT = '/home/test/Documents/Old Song/Old Song.mgd';

test('IMPORT MAGDA PROJECT: the shell picks the file and the menu says what came over', async ({
  page,
  core,
}) => {
  await page.addInitScript((picked) => {
    (window as unknown as { kbShell: unknown }).kbShell = { pickProject: async () => picked };
  }, OLD_PROJECT);
  await openApp(page, core);
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Import MAGDA project' }).click();
  await expect(page.getByText('IMPORTING…')).toBeVisible();
  expect((await core.waitFor('song.importMagda')).args).toEqual({ path: OLD_PROJECT });
  await expect(page.getByText('Imported: 5 tracks, 12 clips, 8 recordings')).toBeVisible();
  // What did not come over as it was stays readable after the new song is on screen.
  await expect(page.getByText('6 hits of "Clave-Hard" play as closed hi-hat')).toBeVisible();
  await expect(page.getByText('Effects, instruments and sends are not brought over')).toBeVisible();
  await expect(page.locator('.songname')).toContainText('OLD SONG');
});

test('IMPORT MAGDA PROJECT: a cancelled pick sends nothing and leaves the menu as it was', async ({
  page,
  core,
}) => {
  await page.addInitScript(() => {
    (window as unknown as { kbShell: unknown }).kbShell = { pickProject: async () => '' };
  });
  await openApp(page, core);
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Import MAGDA project' }).click();
  await expect(page.getByRole('menuitem', { name: 'New song' })).toBeVisible();
  await expect(page.getByText('IMPORTING…')).toHaveCount(0);
  expect(core.commands.filter((c) => c.name === 'song.importMagda')).toEqual([]);
});

test('IMPORT MAGDA PROJECT in a browser asks for the path; a refusal is in plain words', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Import MAGDA project' }).click();
  const path = page.getByRole('textbox', { name: 'Path of the MAGDA project' });
  core.failNext('song.importMagda', 'That file is not a MAGDA project (.mgd)');
  await path.fill('/home/test/notes.txt');
  await path.press('Enter');
  await expect(page.locator('.toast')).toContainText('That file is not a MAGDA project (.mgd)');
  await expect(page.getByText('Nothing was imported.')).toBeVisible();
  await expect(page.locator('.songname')).toContainText('GUITAR-TEST');

  // A second try from the same menu: this one goes through.
  await page.locator('.songname').click();
  await page.locator('.songname').click();
  await page.getByRole('menuitem', { name: 'Import MAGDA project' }).click();
  await page.getByRole('textbox', { name: 'Path of the MAGDA project' }).fill(OLD_PROJECT);
  await page.getByRole('button', { name: 'Import' }).click();
  expect((await core.waitFor('song.importMagda', 2)).args).toEqual({ path: OLD_PROJECT });
  await expect(page.getByText('Imported: 5 tracks, 12 clips, 8 recordings')).toBeVisible();
});

test('export MP3 takes the time selection, or the whole song with no loop', async ({
  page,
  core,
}) => {
  await openApp(page, core);
  await drag(
    page,
    [await beatX(page, 70), await laneY(page, 2)],
    [await beatX(page, 74), await laneY(page, 2)],
  );
  await page.locator('.songname').click();
  const item = page.getByRole('menuitem', { name: 'Export MP3' });
  await expect(item).toContainText('the selection (bars 18–19)');
  await item.click();
  expect((await core.waitFor('export.mp3')).args).toEqual({ start: 70, end: 74 });
  await expect(page.getByText(/^Saved: /)).toBeVisible();

  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+l');
  await expect.poll(() => core.song.session.loop.on).toBe(false);
  await page.locator('.songname').click();
  await expect(item).toContainText('the whole song');
  await item.click();
  expect((await core.waitFor('export.mp3', 2)).args).toEqual({});
});

test.describe('in the KrasiBeats window (kbShell)', () => {
  test('the token comes from kbShell.getToken, not the URL; POP OUT asks the shell', async ({
    page,
    core,
  }) => {
    await page.addInitScript((token) => {
      const w = window as unknown as { kbShell: unknown; popped: number };
      w.popped = 0;
      w.kbShell = {
        getToken: async () => token,
        popOutAgent: (...args: unknown[]) => (w.popped = 1 + args.length * 10),
      };
    }, core.token);
    await page.goto(`${core.url}/`);
    await expect(page.locator('.clip').first()).toBeVisible();
    await page.keyboard.press('Control+k');
    await page.getByRole('button', { name: 'Pop out into its own window' }).click();
    // Called once, with no arguments: the agent window fetches its own token.
    expect(await page.evaluate(() => (window as unknown as { popped: number }).popped)).toBe(1);
  });

  test('after a lost connection the window asks the shell for the token again', async ({
    page,
    core,
  }) => {
    let asked = 0;
    await page.exposeFunction('kbTestToken', () => {
      asked += 1;
      return core.token;
    });
    await page.addInitScript(() => {
      const w = window as unknown as { kbShell: unknown; kbTestToken: () => Promise<string> };
      w.kbShell = { getToken: () => w.kbTestToken() };
    });
    await page.goto(`${core.url}/`);
    await expect(page.locator('.clip').first()).toBeVisible();
    expect(asked).toBe(1);
    // The core restarted with a new token: the one in memory is no good any more.
    core.rotateToken();
    core.dropEvents();
    await expect.poll(() => asked).toBeGreaterThanOrEqual(2);
    await expect(page.locator('.banners')).not.toContainText('Core disconnected', {
      timeout: 8000,
    });
    await page.locator('.hd').first().getByRole('button', { name: 'Mute RHYTHM' }).click();
    await core.waitFor('track.mute');
    // Nothing went out with the token from before the restart.
    expect(core.staleTokenUses()).toBe(0);
  });

  test('while the shell has no token for the port, the window sends nothing', async ({
    page,
    core,
  }) => {
    let give = true;
    await page.exposeFunction('kbTestToken', () => (give ? core.token : ''));
    await page.addInitScript(() => {
      const w = window as unknown as { kbShell: unknown; kbTestToken: () => Promise<string> };
      w.kbShell = { getToken: () => w.kbTestToken() };
    });
    await page.goto(`${core.url}/`);
    await expect(page.locator('.clip').first()).toBeVisible();
    // Whatever answers on the port now is not a core the shell vouches for.
    give = false;
    core.rotateToken();
    core.dropEvents();
    await expect(page.locator('.banners')).toContainText('Core disconnected');
    await page.locator('.hd').first().getByRole('button', { name: 'Mute RHYTHM' }).click();
    await page.waitForTimeout(1500);
    expect(core.staleTokenUses()).toBe(0);
    expect(core.edits()).toEqual([]);
  });

  test('the agent window takes its token from the shell too', async ({ page, core }) => {
    await page.addInitScript((token) => {
      (window as unknown as { kbShell: unknown }).kbShell = { getToken: async () => token };
    }, core.token);
    await page.goto(`${core.url}/#view=agent`);
    const panel = page.getByRole('dialog', { name: 'Agent' });
    await panel.getByRole('textbox', { name: 'Tell the agent' }).fill('tighten bars 25-27');
    await panel.getByRole('textbox', { name: 'Tell the agent' }).press('Enter');
    await expect(panel.locator('.ai').last()).toContainText('14 hits moved');
  });

  test('an empty token in the agent window shows the same message, not a dead panel', async ({
    page,
    core,
  }) => {
    await page.addInitScript(() => {
      (window as unknown as { kbShell: unknown }).kbShell = { getToken: async () => '' };
    });
    await page.goto(`${core.url}/#view=agent`);
    await expect(page.getByRole('status')).toContainText('could not reach its core');
    await expect(page.getByRole('dialog', { name: 'Agent' })).toHaveCount(0);
  });

  test('an empty token from the shell shows that the core cannot be reached', async ({
    page,
    core,
  }) => {
    await page.addInitScript(() => {
      (window as unknown as { kbShell: unknown }).kbShell = { getToken: async () => '' };
    });
    await page.goto(`${core.url}/#t=${core.token}`);
    await expect(page.getByRole('status')).toContainText('could not reach its core');
    await page.waitForTimeout(300);
    expect(core.commands).toEqual([]);
  });
});
