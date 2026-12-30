// Groups of tracks as the window tests use them.
import type { Locator, Page } from '@playwright/test';
import { createGroup, setGroupFlag } from '../../core/src/model/group-ops.ts';
import { tidyGroups } from '../../core/src/model/groups.ts';
import type { MockCore } from './mock-core.ts';

/** Groups tracks of the test's song before the page opens; answers the group's id. */
export function grouped(
  core: MockCore,
  trackIds: string[],
  name: string,
  { open = true } = {},
): string {
  const id = createGroup(core.song, trackIds, name);
  setGroupFlag(core.song, id, 'open', open);
  tidyGroups(core.song);
  return id;
}

/** RHYTHM, DOUBLE and LEAD in a group, over DRUMS and VOCALS. */
export const guitars = (core: MockCore, at: { open?: boolean } = {}): string =>
  grouped(core, ['t1', 't3', 't24'], 'GUITARS', at);

/** The header of a group in the song. */
export const bar = (page: Page, name = 'GUITARS'): Locator =>
  page.getByRole('group', { name: `Group ${name}`, exact: true });
/** Its ▾ or ▸, on the header and in the mixer. */
export const opener = (within: Locator): Locator =>
  within.getByRole('button', { name: /^\d+ tracks? of / });

/** The name of every row, from top to bottom; a group's is in brackets. */
export const rows = (page: Page): Promise<string[]> =>
  page.locator('.headcol .hcell').evaluateAll((cells) =>
    cells.map((cell) => {
      const name = cell.querySelector('.hname')?.textContent ?? '';
      return cell.classList.contains('group') ? `[${name}]` : name;
    }),
  );

/** A point of the lane of a track or a group, by its id: `beat` across it, `y` from its top. */
export async function onLane(
  page: Page,
  id: string,
  x: number,
  y?: number,
): Promise<[number, number]> {
  const box = (await page.locator(`[data-lane="${id}"]`).boundingBox())!;
  return [x, box.y + (y ?? box.height / 2)];
}
