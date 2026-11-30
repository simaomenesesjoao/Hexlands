import { describe, expect, it } from 'vitest';
import { ExternalBot, TestClient, createRoom, joinRoom, testServer } from './util.ts';

describe('bot offers to people', () => {
  it('a bot holds its turn while a connected person has not answered its offer, and moves on once they do', async () => {
    const server = await testServer(undefined, { offerWaitMs: 15_000 });
    try {
      const host = await createRoom(server.port);
      host.send({ t: 'addBot', strategy: 'greedy' });
      await host.waitFor((c) => c.last!.view.players.length === 2, 5000, 'bot');
      const room = server.manager.get(host.welcome!.room)!;
      const bot = host.last!.view.players.find((p) => p.kind === 'bot')!.id;
      const me = host.welcome!.playerId;

      await host.admin({ action: 'inject', event: { type: 'TradeProposed', id: 900, from: bot, give: { wood: 1 }, get: { ore: 1 }, to: null } });
      const wait = room.offerWait(bot);
      expect(wait).toBeGreaterThan(14_000);
      expect(wait).toBeLessThanOrEqual(15_000);

      // offers to someone else (not me) don't hold anything up
      await host.admin({ action: 'inject', event: { type: 'TradeCancelled', id: 900 } });
      await host.admin({ action: 'inject', event: { type: 'TradeProposed', id: 901, from: bot, give: { wood: 1 }, get: { ore: 1 }, to: ['p9'] } });
      expect(room.offerWait(bot)).toBe(0);
      await host.admin({ action: 'inject', event: { type: 'TradeCancelled', id: 901 } });

      // a "no" releases the bot at once, and so does a "yes" (it can trade)
      await host.admin({ action: 'inject', event: { type: 'TradeProposed', id: 902, from: bot, give: { wood: 1 }, get: { ore: 1 }, to: null } });
      expect(room.offerWait(bot)).toBeGreaterThan(0);
      await host.admin({ action: 'inject', event: { type: 'TradeResponded', id: 902, player: me, accept: false } });
      expect(room.offerWait(bot)).toBe(0);
      await host.admin({ action: 'inject', event: { type: 'TradeProposed', id: 903, from: bot, give: { wood: 1 }, get: { ore: 1 }, to: null } });
      await host.admin({ action: 'inject', event: { type: 'TradeResponded', id: 903, player: me, accept: true } });
      expect(room.offerWait(bot)).toBe(0);
      await host.admin({ action: 'inject', event: { type: 'TradeCancelled', id: 903 } });

      // nobody is waited for once they disconnect
      await host.admin({ action: 'inject', event: { type: 'TradeProposed', id: 904, from: bot, give: { wood: 1 }, get: { ore: 1 }, to: null } });
      expect(room.offerWait(bot)).toBeGreaterThan(0);
      host.close();
      await new Promise((r) => setTimeout(r, 200));
      expect(room.offerWait(bot)).toBe(0);
    } finally {
      await server.close();
    }
  });
});

describe('rematch', () => {
  it('after a game, anyone can start a rematch: same settings, rules and bots; the table is told; people join it', async () => {
    const server = await testServer();
    try {
      const host = await createRoom(server.port, 'Ana');
      const guest = await joinRoom(server.port, host.welcome!.room, 'Bea');
      host.send({ t: 'addBot', strategy: 'planner' });
      await host.waitFor((c) => c.last!.view.players.length === 3, 5000, 'bot');
      expect(await host.command({ type: 'SetSettings', victoryPoints: 12, discardLimit: 9 })).toMatchObject({ t: 'ack' });
      expect(await host.command({ type: 'SetRule', rule: 'balanced-dice', enabled: true })).toMatchObject({ t: 'ack' });
      const botName = host.last!.view.players.find((p) => p.kind === 'bot')!.name;

      // not before the game is over
      guest.send({ t: 'rematch' });
      await guest.waitFor((c) => c.errors.some((e) => e.code === 'not_finished'), 5000, 'refusal');

      await host.command({ type: 'StartGame' });
      await host.admin({ action: 'inject', event: { type: 'GameWon', player: host.welcome!.playerId, points: 12 } });
      await guest.waitFor((c) => c.last?.view.phase === 'finished', 5000, 'finished');

      guest.send({ t: 'rematch' });
      const told = (c: TestClient) => c.messages.find((m) => m.t === 'rematch') as { room: string; by: string } | undefined;
      await host.waitFor((c) => !!told(c), 5000, 'host told');
      await guest.waitFor((c) => !!told(c), 5000, 'guest told');
      const code = told(host)!.room;
      expect(told(host)!.by).toBe('Bea');
      expect(told(guest)!.room).toBe(code);
      expect(code).not.toBe(host.welcome!.room);

      // asking again gives the same room
      host.send({ t: 'rematch' });
      await host.waitFor((c) => c.messages.filter((m) => m.t === 'rematch').length >= 2, 5000, 'same room');
      expect((host.messages.filter((m) => m.t === 'rematch').at(-1) as { room: string }).room).toBe(code);

      // the guest joins first and hosts the new room; it has the same settings, rules and bot
      const again = await joinRoom(server.port, code, 'Bea');
      const view = again.last!.view;
      expect(view.phase).toBe('lobby');
      expect(view.hostId).toBe(again.welcome!.playerId);
      expect(view.settings.vpToWin).toBe(12);
      expect(view.settings.discardLimit).toBe(9);
      expect(view.rules).toContain('balanced-dice');
      const bots = view.players.filter((p) => p.kind === 'bot');
      expect(bots.map((p) => [p.name, p.strategy])).toEqual([[botName, 'planner']]);
      const ana = await joinRoom(server.port, code, 'Ana');
      expect(ana.last!.view.players.filter((p) => p.kind === 'human').map((p) => p.name).sort()).toEqual(['Ana', 'Bea']);

      // someone reconnecting to the old game later still hears about it
      const late = await TestClient.connect(server.port);
      late.hello({ token: host.welcome!.token, room: host.welcome!.room });
      await late.waitFor((c) => !!told(c), 5000, 'late told');
      expect(told(late)!.room).toBe(code);
    } finally {
      await server.close();
    }
  });
});

describe('nemesis and a person', () => {
  it('its "pay up" offer waits for the person to answer before it trades or moves on', async () => {
    const server = await testServer(undefined, { offerWaitMs: 15_000 });
    try {
      const host = await createRoom(server.port, 'Zed');
      host.send({ t: 'addBot', strategy: 'nemesis' });
      await host.waitFor((c) => c.last!.view.players.length === 2, 5000, 'bot');
      await host.command({ type: 'SetSettings', turnSeconds: 0 });
      const me = host.welcome!.playerId;
      new ExternalBot(host, 'greedy'); // plays my seat, answers offers like a person would (slowly enough to need the wait)
      await host.command({ type: 'StartGame' });
      const events = () => host.messages.flatMap((m) => (m.t === 'update' && !m.history ? m.events : []));
      const answered = () => {
        const offers = events().filter((e) => e.type === 'TradeProposed' && e.to?.length === 1 && e.to[0] === me);
        return offers.filter((o) => o.type === 'TradeProposed' && events().some((e) => e.type === 'TradeResponded' && e.id === o.id && e.player === me));
      };
      await host.waitFor(() => answered().length >= 2 || host.last?.view.phase === 'finished', 120_000, 'two pay-up offers answered');
      const ev = events();
      expect(answered().length).toBeGreaterThanOrEqual(1);
      expect(ev.some((e) => e.type === 'Chat' && e.text.startsWith('Pay up, Zed'))).toBe(true);
      // every pay-up offer was answered before it was settled
      for (const o of ev.filter((e) => e.type === 'TradeProposed' && e.to?.length === 1 && e.to[0] === me)) {
        if (o.type !== 'TradeProposed') continue;
        const at = (type: string) => ev.findIndex((e) => e.type === type && (e as { id?: number }).id === o.id);
        const answer = at('TradeResponded');
        const end = Math.max(at('TradeCompleted'), at('TradeCancelled'));
        if (end >= 0) expect(answer, `offer ${o.id} answered before it was settled`).toBeGreaterThanOrEqual(0);
        if (end >= 0) expect(answer).toBeLessThan(end);
      }
    } finally {
      await server.close();
    }
  }, 150_000);
});
