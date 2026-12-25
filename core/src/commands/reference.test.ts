import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMMANDS } from './registry.ts';

// docs/api.md is where a person or an agent looks a command up: a command with no row, or with two,
// leaves them guessing which text is true.
describe('the command reference (docs/api.md)', () => {
  it('has one row for every command of the table, and no row for anything else', async () => {
    const page = await readFile(join(import.meta.dirname, '../../../docs/api.md'), 'utf8');
    const rows = new Map<string, number>();
    for (const [, name] of page.matchAll(/^\| `([a-zA-Z0-9.]+)`/gm)) {
      rows.set(name!, (rows.get(name!) ?? 0) + 1);
    }
    expect([...COMMANDS.keys()].filter((name) => rows.get(name) !== 1)).toEqual([]);
    expect([...rows.keys()].filter((name) => !COMMANDS.has(name))).toEqual([]);
  });
});
