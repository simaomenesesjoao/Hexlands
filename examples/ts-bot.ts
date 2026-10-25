// Minimal external bot: joins a room and plays random legal commands.
// Usage: npx tsx examples/ts-bot.ts ROOM [name] [ws://host:3000/ws]
import WebSocket from 'ws';

const [room, name = 'TsBot', url = 'ws://localhost:3000/ws'] = process.argv.slice(2);
if (!room) throw new Error('usage: ts-bot.ts ROOM [name] [url]');

const RESOURCES = ['wood', 'brick', 'sheep', 'wheat', 'ore'];
const ws = new WebSocket(url);
let last: any = null;
let waiting = false;
let nextId = 1;

const send = (m: object) => ws.send(JSON.stringify(m));

function act() {
  if (waiting || !last || !['setup', 'playing'].includes(last.view.phase)) return;
  const { commands, parameterized } = last.legal;
  const discard = parameterized.find((p: any) => p.type === 'Discard');
  let command: any = null;
  if (discard) {
    // choose `count` random cards from our hand
    const pool: string[] = [];
    for (const r of RESOURCES) for (let i = 0; i < last.view.myHand[r]; i++) pool.push(r);
    const resources: Record<string, number> = {};
    for (let i = 0; i < discard.count; i++) {
      const r = pool.splice(Math.floor(Math.random() * pool.length), 1)[0];
      resources[r] = (resources[r] ?? 0) + 1;
    }
    command = { type: 'Discard', resources };
  } else if (commands.length) {
    // Prefer building over passing, otherwise anything goes. Legal commands can be sent verbatim.
    const prefer = commands.filter((c: any) => /^Build|^Buy/.test(c.type));
    const pool = prefer.length ? prefer : commands;
    command = pool[Math.floor(Math.random() * pool.length)];
  }
  if (!command) return;
  waiting = true;
  send({ t: 'command', id: nextId++, command });
}

ws.on('open', () => send({ t: 'hello', protocol: 1, kind: 'external', name, strategy: 'ts-example', room }));
ws.on('message', (raw) => {
  const msg = JSON.parse(raw.toString());
  switch (msg.t) {
    case 'welcome':
      console.log(`joined room ${msg.room} as ${msg.playerId}; token ${msg.token}`);
      break;
    case 'update':
      last = msg;
      if (msg.view.phase === 'finished') {
        console.log(`game over, winner: ${msg.view.winner}${msg.view.winner === msg.view.me ? ' (me!)' : ''}`);
        ws.close();
        return;
      }
      act();
      break;
    case 'ack':
    case 'reject':
      waiting = false;
      act();
      break;
    case 'error':
      console.error(`server error ${msg.code}: ${msg.message}`);
      break;
  }
});
ws.on('close', () => process.exit(0));
