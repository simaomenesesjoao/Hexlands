import { describe, expect, it } from 'vitest';
import { legalCommands, topo, total } from '../src/index.ts';
import { afterSetup, current, edit, expectReject, give, giveDev, placeBuilding, roll, run } from './helpers.ts';

function main(seed = 41, n = 3) {
  const g = afterSetup(n, seed);
  edit(g, (s) => {
    s.robber = s.tiles.find((x) => x.terrain === 'desert')!.id;
  });
  roll(g, 1, 1);
  return g;
}
const hand = (g: ReturnType<typeof main>, id: string) => g.state.players.find((p) => p.id === id)!.hand;
const ids = (g: ReturnType<typeof main>) => g.state.players.map((p) => p.id);

describe('development cards', () => {
  it('buying costs sheep+wheat+ore and the card cannot be played the same turn', () => {
    const g = main();
    const me = current(g);
    give(g, me, { sheep: 1, wheat: 1, ore: 1 });
    const deck = g.state.devDeck.length;
    run(g, { type: 'BuyDevCard', player: me });
    expect(g.state.devDeck.length).toBe(deck - 1);
    const card = g.state.players.find((p) => p.id === me)!.dev.at(-1)!;
    expect(card.turn).toBe(g.state.turn!.number);
    const cmds = legalCommands(g.state, me).commands;
    expect(cmds.some((c) => c.type === 'PlayKnight')).toBe(false);
    edit(g, (s) => {
      s.players.find((p) => p.id === me)!.dev = [{ card: 'knight', turn: s.turn!.number }];
    });
    expect(expectReject(g, { type: 'PlayKnight', player: me })).toMatch(/no playable knight/);
  });

  it('only one development card per turn', () => {
    const g = main();
    const me = current(g);
    giveDev(g, me, 'monopoly');
    giveDev(g, me, 'monopoly');
    run(g, { type: 'PlayMonopoly', player: me, resource: 'wood' });
    expect(expectReject(g, { type: 'PlayMonopoly', player: me, resource: 'ore' })).toMatch(/no playable/);
  });

  it('monopoly takes every card of a type from every opponent', () => {
    const g = main();
    const me = current(g);
    const [a, b] = ids(g).filter((i) => i !== me);
    give(g, a, { ore: 3 });
    give(g, b, { ore: 2 });
    const before = hand(g, me).ore + hand(g, a).ore + hand(g, b).ore;
    giveDev(g, me, 'monopoly');
    run(g, { type: 'PlayMonopoly', player: me, resource: 'ore' });
    expect(hand(g, a).ore).toBe(0);
    expect(hand(g, b).ore).toBe(0);
    expect(hand(g, me).ore).toBe(before);
  });

  it('year of plenty takes two from the bank, refused if the bank cannot cover', () => {
    const g = main();
    const me = current(g);
    giveDev(g, me, 'yearOfPlenty');
    edit(g, (s) => {
      const take = s.bank.ore - 1;
      s.bank.ore = 1;
      s.players[0].hand.ore += take;
    });
    expect(expectReject(g, { type: 'PlayYearOfPlenty', player: me, resources: ['ore', 'ore'] })).toMatch(/bank/);
    const before = hand(g, me).wood;
    run(g, { type: 'PlayYearOfPlenty', player: me, resources: ['wood', 'ore'] });
    expect(hand(g, me).wood).toBe(before + 1);
    expect(g.state.bank.ore).toBe(0);
  });

  it('road building places two free roads and then returns to the main step', () => {
    const g = main();
    const me = current(g);
    giveDev(g, me, 'roadBuilding');
    run(g, { type: 'PlayRoadBuilding', player: me });
    expect(g.state.turn!.step).toBe('roadBuilding');
    const before = hand(g, me);
    for (let i = 0; i < 2; i++) {
      const road = legalCommands(g.state, me).commands.find((c) => c.type === 'BuildRoad')!;
      run(g, road);
    }
    expect(g.state.turn!.step).toBe('main');
    expect(hand(g, me)).toEqual(before);
    expect(g.state.players.find((p) => p.id === me)!.pieces.road).toBe(11);
  });

  it('a knight before rolling returns to the roll step afterwards', () => {
    const g = afterSetup(3, 42);
    const me = current(g);
    giveDev(g, me, 'knight');
    run(g, { type: 'PlayKnight', player: me });
    expect(g.state.turn!.step).toBe('robber');
    const hex = g.state.tiles.find((t) => t.id !== g.state.robber)!.id;
    run(g, { type: 'MoveRobber', player: me, hex });
    // either steal step or back to roll
    if (g.state.turn!.step === 'steal') {
      const v = legalCommands(g.state, me).commands.find((c) => c.type === 'StealFrom')!;
      run(g, v);
    }
    expect(g.state.turn!.step).toBe('roll');
    expect(g.state.turn!.rolled).toBe(false);
  });
});

describe('bank trades', () => {
  it('4:1 by default', () => {
    const g = main();
    const me = current(g);
    edit(g, (s) => {
      s.buildings = {};
    });
    give(g, me, { wood: 4 });
    const w = hand(g, me).wood;
    expect(expectReject(g, { type: 'BankTrade', player: me, give: 'wood', get: 'wood' })).toMatch(/different/);
    run(g, { type: 'BankTrade', player: me, give: 'wood', get: 'ore' });
    expect(hand(g, me).wood).toBe(w - 4);
  });

  it('3:1 on a generic port and 2:1 on a matching port', () => {
    const g = main(43);
    const me = current(g);
    const t = topo(g.state);
    edit(g, (s) => {
      s.buildings = {};
    });
    const generic = g.state.ports.find((p) => p.type === 'any')!;
    placeBuilding(g, me, t.edgeVertices[generic.edge][0]);
    give(g, me, { brick: 3 });
    const b = hand(g, me).brick;
    run(g, { type: 'BankTrade', player: me, give: 'brick', get: 'ore' });
    expect(hand(g, me).brick).toBe(b - 3);

    const special = g.state.ports.find((p) => p.type === 'wood')!;
    placeBuilding(g, me, t.edgeVertices[special.edge][0]);
    give(g, me, { wood: 2 });
    const w = hand(g, me).wood;
    run(g, { type: 'BankTrade', player: me, give: 'wood', get: 'sheep' });
    expect(hand(g, me).wood).toBe(w - 2);
  });
});

describe('player trades', () => {
  function setup() {
    const g = main(44, 4);
    const me = current(g);
    const [a, b, c] = ids(g).filter((i) => i !== me);
    edit(g, (s) => {
      // start from empty hands so setup resources do not matter (bank stays conserved)
      for (const p of s.players) {
        for (const r of ['wood', 'brick', 'sheep', 'wheat', 'ore'] as const) {
          s.bank[r] += p.hand[r];
          p.hand[r] = 0;
        }
      }
    });
    give(g, me, { wood: 2 });
    give(g, a, { ore: 2 });
    give(g, b, { ore: 1 });
    return { g, me, a, b, c };
  }

  it('propose, accept, confirm swaps the cards', () => {
    const { g, me, a } = setup();
    const w = hand(g, me).wood;
    const o = hand(g, me).ore;
    run(g, { type: 'ProposeTrade', player: me, give: { wood: 1 }, get: { ore: 1 } });
    const id = g.state.trades[0].id;
    run(g, { type: 'RespondTrade', player: a, tradeId: id, accept: true });
    expect(expectReject(g, { type: 'RespondTrade', player: a, tradeId: id, accept: false })).toMatch(/already/);
    run(g, { type: 'ConfirmTrade', player: me, tradeId: id, with: a });
    expect(g.state.trades).toHaveLength(0);
    expect(hand(g, me).wood).toBe(w - 1);
    expect(hand(g, me).ore).toBe(o + 1);
  });

  it('cannot confirm without acceptance, cannot accept without the cards, only proposer cancels', () => {
    const { g, me, a, b, c } = setup();
    run(g, { type: 'ProposeTrade', player: me, give: { wood: 1 }, get: { ore: 2 } });
    const id = g.state.trades[0].id;
    expect(expectReject(g, { type: 'ConfirmTrade', player: me, tradeId: id, with: a })).toMatch(/not accepted/);
    expect(expectReject(g, { type: 'RespondTrade', player: b, tradeId: id, accept: true })).toMatch(/afford/);
    expect(expectReject(g, { type: 'RespondTrade', player: me, tradeId: id, accept: true })).toMatch(/own trade/);
    expect(expectReject(g, { type: 'CancelTrade', player: c, tradeId: id })).toMatch(/proposer/);
    run(g, { type: 'RespondTrade', player: c, tradeId: id, accept: false });
    run(g, { type: 'CancelTrade', player: me, tradeId: id });
    expect(g.state.trades).toHaveLength(0);
  });

  it('honours a restricted partner list and validates offers', () => {
    const { g, me, a, b } = setup();
    expect(expectReject(g, { type: 'ProposeTrade', player: me, give: { wood: 1 }, get: {} })).toMatch(/both sides/);
    expect(expectReject(g, { type: 'ProposeTrade', player: me, give: { wood: 1 }, get: { wood: 1 } })).toMatch(/itself/);
    expect(expectReject(g, { type: 'ProposeTrade', player: me, give: { ore: 5 }, get: { wood: 1 } })).toMatch(/do not have/);
    expect(expectReject(g, { type: 'ProposeTrade', player: me, give: { wood: -1 }, get: { ore: 1 } })).toMatch(/invalid/);
    run(g, { type: 'ProposeTrade', player: me, give: { wood: 1 }, get: { ore: 1 }, to: [a] });
    expect(expectReject(g, { type: 'RespondTrade', player: b, tradeId: g.state.trades[0].id, accept: false })).toMatch(/not offered/);
  });

  it('several offers can be open at once, are capped, and ending the turn clears them', () => {
    const { g, me, a } = setup();
    run(g, { type: 'ProposeTrade', player: me, give: { wood: 1 }, get: { ore: 1 } });
    run(g, { type: 'ProposeTrade', player: me, give: { wood: 2 }, get: { ore: 1 } });
    expect(g.state.trades).toHaveLength(2);
    const [t1, t2] = g.state.trades;
    expect(t1.id).not.toBe(t2.id);
    // answering and completing one leaves the other open
    run(g, { type: 'RespondTrade', player: a, tradeId: t1.id, accept: true });
    run(g, { type: 'ConfirmTrade', player: me, tradeId: t1.id, with: a });
    expect(g.state.trades.map((t) => t.id)).toEqual([t2.id]);
    for (let i = 0; i < 3; i++) run(g, { type: 'ProposeTrade', player: me, give: { wood: 1 }, get: { ore: 1 } });
    expect(g.state.trades).toHaveLength(4);
    expect(expectReject(g, { type: 'ProposeTrade', player: me, give: { wood: 1 }, get: { ore: 1 } })).toMatch(/at most/);
    run(g, { type: 'EndTurn', player: me });
    expect(g.state.trades).toHaveLength(0);
  });

  it('cannot confirm if the proposer spent the cards in the meantime', () => {
    const { g, me, a } = setup();
    run(g, { type: 'ProposeTrade', player: me, give: { wood: 2 }, get: { ore: 1 } });
    const id = g.state.trades[0].id;
    run(g, { type: 'RespondTrade', player: a, tradeId: id, accept: true });
    edit(g, (s) => {
      s.players.find((p) => p.id === me)!.hand.wood = 0;
    });
    expect(expectReject(g, { type: 'ConfirmTrade', player: me, tradeId: id, with: a })).toMatch(/afford/);
    expect(total(hand(g, me))).toBeGreaterThanOrEqual(0);
  });
});
