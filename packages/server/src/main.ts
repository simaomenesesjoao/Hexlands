import path from 'node:path';
import QRCode from 'qrcode';
import { computeBuildId } from './build.ts';
import { lanAddresses, startServer } from './server.ts';

const port = Number(process.env.PORT ?? 3000);
const dataDir = path.resolve(process.env.DATA_DIR ?? 'data');
const staticDir = path.resolve(process.env.STATIC_DIR ?? path.join(import.meta.dirname, '../../client/dist'));
const delay = Number(process.env.BOT_DELAY_MS ?? 1000);
const engineDir = path.join(import.meta.dirname, '../../engine/src');

const server = await startServer({
  port,
  host: process.env.HOST ?? '0.0.0.0',
  dataDir,
  staticDir,
  botDelayMs: [delay * 0.6, delay * 1.4],
  // how long a bot waits for people to answer its trade offer
  offerWaitMs: process.env.OFFER_WAIT_MS ? Number(process.env.OFFER_WAIT_MS) : undefined,
  // Client bundle plus engine/server sources: a change to any of them means connected browsers should reload.
  buildId: () => computeBuildId([staticDir, engineDir, import.meta.dirname]),
  // Snapshots written by this same engine code are trusted when a room is loaded; after a change the log is replayed and checked.
  codeVersion: computeBuildId([engineDir]),
});

console.log(`\nHexlands is running. Data directory: ${dataDir}`);
console.log(`  on this machine:  http://localhost:${server.port}`);
for (const ip of lanAddresses()) console.log(`  on your network:  http://${ip}:${server.port}`);
const first = lanAddresses()[0];
if (first && process.stdout.isTTY) {
  const url = `http://${first}:${server.port}`;
  console.log(`Scan to open ${url} on a phone:\n`);
  console.log(await QRCode.toString(url, { type: 'terminal', small: true }));
}
console.log('');

const stop = async () => {
  server.announce({ t: 'notice', kind: 'restart', message: 'The server is restarting. You will reconnect automatically.' });
  await new Promise((r) => setTimeout(r, 150));
  await server.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
