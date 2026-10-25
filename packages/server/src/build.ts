import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Short id of the code players run: a hash of the contents of every file under `dirs`
 * (skipping node_modules and tests). It changes when the client is rebuilt or when engine/server
 * sources change, which is what tells connected browsers to reload.
 */
export function computeBuildId(dirs: string[]): string {
  const hash = crypto.createHash('sha1');
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === 'node_modules' || e.name === 'test' || e.name.startsWith('.')) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full);
      else if (e.isFile()) {
        hash.update(path.relative(dirs[0], full));
        hash.update(fs.readFileSync(full));
      }
    }
  };
  for (const d of dirs) walk(d);
  return hash.digest('hex').slice(0, 12);
}
