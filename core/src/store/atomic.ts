// Crash-safe file writes: temp file in the same folder, fsync, rename, fsync the folder.
import { randomBytes } from 'node:crypto';
import { access, open, rename, unlink } from 'node:fs/promises';
import { dirname, join, parse } from 'node:path';
import { fileStamp } from '../model/time.ts';

export async function writeFileAtomic(
  path: string,
  data: string | Buffer,
  mode = 0o644,
): Promise<void> {
  const temp = `${path}.tmp-${process.pid}-${randomBytes(4).toString('hex')}`;
  try {
    const fh = await open(temp, 'w', mode);
    try {
      await fh.writeFile(data);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(temp, path);
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
  await syncDir(dirname(path));
}

/** Gives a file that cannot be read a name that says so, one that is free, and returns that name. */
export async function setAside(path: string, now = Date.now()): Promise<string> {
  const { dir, name, ext } = parse(path);
  const base = `${name}.damaged-${fileStamp(new Date(now))}`;
  for (let n = 1; ; n++) {
    const kept = n === 1 ? `${base}${ext}` : `${base}-${n}${ext}`;
    const taken = await access(join(dir, kept)).then(
      () => true,
      () => false,
    );
    if (taken) continue;
    await rename(path, join(dir, kept));
    await syncDir(dir);
    return kept;
  }
}

async function syncDir(dir: string): Promise<void> {
  try {
    const fh = await open(dir, 'r');
    try {
      await fh.sync();
    } finally {
      await fh.close();
    }
  } catch {
    // Some filesystems refuse fsync on a directory; the rename is still atomic there.
  }
}
