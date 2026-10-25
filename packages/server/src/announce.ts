import fs from 'node:fs';
import path from 'node:path';

// Operator CLI: tell everyone connected to this server that something changed.
//   npm run announce -- "Added a new rule"            (browsers reload)
//   npm run announce -- "Just so you know" --info     (message only, no reload)
const args = process.argv.slice(2);
const info = args.includes('--info');
const message = args.filter((a) => a !== '--info').join(' ').trim();
if (!message) {
  console.error('usage: npm run announce -- "message" [--info]');
  process.exit(1);
}
const dataDir = path.resolve(process.env.DATA_DIR ?? 'data');
const token = fs.readFileSync(path.join(dataDir, 'announce.token'), 'utf8').trim();
const res = await fetch(`http://127.0.0.1:${process.env.PORT ?? 3000}/api/announce`, {
  method: 'POST',
  headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify({ message, reload: !info }),
});
console.log(res.ok ? `sent: ${await res.text()}` : `failed: ${res.status} ${await res.text()}`);
process.exit(res.ok ? 0 : 1);
