import { hexId, parallelogramHexCoords, standardHexCoords, topologyFor } from './geometry.ts';
import { hexCenter } from './geometry.ts';
import { shuffle, type Rng, randInt } from './rng.ts';
import type { DevCard, Expansion, Port, ProgressCard, Resource, Terrain, Tile, Track, TreasureKind } from './types.ts';

const NUMBER_BAG = [2, 3, 3, 4, 4, 5, 5, 6, 6, 8, 8, 9, 9, 10, 10, 11, 11, 12];
const PORT_TYPES: Port['type'][] = ['any', 'any', 'any', 'any', 'wood', 'brick', 'sheep', 'wheat', 'ore'];

/** The standard 18 producing tiles (4/4/4/3/3), then the extras handed out when a map is larger. */
const PRODUCING: Terrain[] = [
  'wood', 'sheep', 'wheat', 'brick', 'ore', 'wood', 'sheep', 'wheat', 'brick', 'ore', 'wood', 'sheep', 'wheat', 'wood', 'sheep', 'wheat', 'brick', 'ore',
];

export interface MapSpec {
  id: string;
  name: string;
  description: string;
  coords: () => [number, number][];
  /** Desert tiles (the robber starts on the first one). */
  deserts: number;
  /** Only put harbours on the outer coast (for maps with a lake). */
  outerHarboursOnly?: boolean;
  /** Hand-drawn maps: the cells ('h' home island, 's' sea, 't' undiscovered treasure island). Overrides `coords`. */
  cells?: () => LayoutCell[];
  /** Only offered when this expansion is on. */
  requires?: Expansion;
  /** A points target of its own, for this many players (3 or 4) with or without Cities & Knights. */
  victoryPoints?: (players: number, ck: boolean) => number;
}

export const MAPS: MapSpec[] = [
  { id: 'classic', name: 'Classic', description: 'The standard 19-tile island.', coords: () => standardHexCoords(2), deserts: 1 },
  {
    id: 'atoll',
    name: 'Atoll',
    description: 'A ring of 18 tiles around a lagoon. Everyone is on the coast.',
    coords: () => standardHexCoords(2).filter(([q, r]) => q !== 0 || r !== 0),
    deserts: 1,
    outerHarboursOnly: true,
  },
  { id: 'longlands', name: 'Longlands', description: 'A wide 5×4 strip of 20 tiles with two deserts.', coords: () => parallelogramHexCoords(5, 4), deserts: 2 },
  {
    id: 'treasure-islands',
    name: 'The Treasure Islands',
    description: 'Seafarers scenario: sail out from the home island and lift the fog on the treasure islands. Treasures, gold, and a point for each island you settle.',
    coords: () => treasureIslandsCells().map((c) => [c.q, c.r] as [number, number]),
    deserts: 1,
    cells: treasureIslandsCells,
    requires: 'seafarers',
    victoryPoints: (players, ck) => (ck ? (players >= 4 ? 17 : 16) : players >= 4 ? 14 : 15),
  },
];
export const DEFAULT_MAP = 'classic';

export const DEV_DECK: DevCard[] = [
  ...Array<DevCard>(14).fill('knight'),
  ...Array<DevCard>(5).fill('victoryPoint'),
  ...Array<DevCard>(2).fill('roadBuilding'),
  ...Array<DevCard>(2).fill('yearOfPlenty'),
  ...Array<DevCard>(2).fill('monopoly'),
];

/** Cities & Knights progress cards: 18 in each of the three decks, as in the printed game. */
export const PROGRESS_DECK: Record<Track, [ProgressCard, number][]> = {
  science: [['alchemist', 2], ['crane', 2], ['mining', 2], ['irrigation', 2], ['printer', 1], ['inventor', 2], ['engineer', 1], ['medicine', 2], ['smith', 2], ['buildRoads', 2]],
  politics: [['bishop', 2], ['diplomat', 2], ['warlord', 2], ['wedding', 2], ['intrigue', 2], ['saboteur', 2], ['spy', 3], ['deserter', 2], ['constitution', 1]],
  trade: [['merchant', 6], ['commercialHarbor', 2], ['merchantFleet', 2], ['masterMerchant', 2], ['tradeMonopoly', 2], ['resourceMonopoly', 4]],
};
export function generateProgressDecks(rng: Rng): Record<Track, ProgressCard[]> {
  const deck = (t: Track) => shuffle(PROGRESS_DECK[t].flatMap(([c, n]) => Array<ProgressCard>(n).fill(c)), rng);
  return { trade: deck('trade'), politics: deck('politics'), science: deck('science') };
}

export interface GeneratedBoard {
  tiles: Tile[];
  ports: Port[];
  robber: string;
  pirate: string | null;
  treasures?: Record<string, TreasureKind>;
  treasureSupply?: TreasureKind[];
}

export interface LayoutCell {
  q: number;
  r: number;
  kind: 'h' | 's' | 't';
}

/**
 * The board of The Treasure Islands (Seafarers scenario): a 19-hex home island, 22 sea hexes and 15 fogged
 * treasure-island hexes around the rim. Rows run top to bottom; `h` is the horizontal position in half-hex steps.
 */
const TREASURE_ROWS: { r: number; from: number; to: number; home: number[]; slots: number[] }[] = [
  { r: 0, from: 4, to: 16, home: [8, 10, 12], slots: [4, 16] },
  { r: 1, from: 3, to: 17, home: [7, 9, 11, 13], slots: [3, 17] },
  { r: 2, from: 4, to: 16, home: [6, 8, 10, 12, 14], slots: [] },
  { r: 3, from: 1, to: 19, home: [7, 9, 11, 13], slots: [3, 17] },
  { r: 4, from: 2, to: 18, home: [8, 10, 12], slots: [2, 18] },
  { r: 5, from: 3, to: 17, home: [], slots: [5, 15] },
  { r: 6, from: 4, to: 16, home: [], slots: [4, 8, 10, 12, 16] },
];
export function treasureIslandsCells(): LayoutCell[] {
  const out: LayoutCell[] = [];
  for (const row of TREASURE_ROWS) {
    for (let h = row.from; h <= row.to; h += 2) {
      out.push({ q: (h - row.r) / 2, r: row.r, kind: row.home.includes(h) ? 'h' : row.slots.includes(h) ? 't' : 's' });
    }
  }
  return out;
}
/** The pirate starts on the sea hex marked "x", on the left edge. */
const TREASURE_PIRATE = hexId(-1, 3);
/** Where the 15 treasure tokens lie (read off the printed board, in world coordinates, snapped to the nearest corner). */
const TREASURE_SPOTS: [number, number][] = (
  [
    [250, 48], [895, 48], [140, 178], [1002, 178], [195, 325], [950, 325], [195, 515], [950, 515],
    [195, 640], [410, 640], [735, 640], [950, 640], [300, 703], [573, 722], [840, 705],
  ] as [number, number][]
).map(([px, py]) => [((px - 30) / 54.25) * (Math.sqrt(3) / 2), ((py - 105) / 93) * 1.5] as [number, number]);

/** Number tokens for `count` producing hexes, spread so that no two 6s/8s touch. */
function placeNumbers(rng: Rng, hexes: string[], topo: ReturnType<typeof topologyFor>, fixedBag?: number[]): number[] {
  const count = hexes.length;
  let bag = fixedBag ? [...fixedBag] : [...NUMBER_BAG];
  if (!fixedBag && count < NUMBER_BAG.length) {
    for (const drop of [2, 12, 3, 11]) if (bag.length > count) bag.splice(bag.indexOf(drop), 1);
  } else if (!fixedBag && count > NUMBER_BAG.length) {
    // more hexes than the standard bag: the extra tokens are the middling ones
    const extra = [4, 5, 9, 10, 3, 11, 6, 8, 5, 9];
    for (let i = 0; bag.length < count; i++) bag.push(extra[i % extra.length]);
  }
  let numbers: number[] = [];
  for (let attempt = 0; attempt < 500; attempt++) {
    numbers = shuffle(bag, rng);
    const byHex = new Map<string, number>();
    hexes.forEach((h, k) => byHex.set(h, numbers[k]));
    let ok = true;
    for (const [h, n] of byHex) {
      if (n !== 6 && n !== 8) continue;
      for (const nb of topo.hexNeighbors[h]) {
        const m = byHex.get(nb);
        if (m === 6 || m === 8) ok = false;
      }
    }
    if (ok) break;
  }
  return numbers;
}

/** Harbours spread around the coast: an edge qualifies when exactly one land hex touches it. */
function placePorts(rng: Rng, coords: [number, number][], topo: ReturnType<typeof topologyFor>, isLand: (h: string) => boolean, outerOnly: boolean): Port[] {
  const centers = coords.map(([q, r]) => hexCenter(q, r));
  const mid = { x: centers.reduce((a, c) => a + c.x, 0) / centers.length, y: centers.reduce((a, c) => a + c.y, 0) / centers.length };
  let coastal = topo.edges
    .filter((e) => topo.edgeHexes[e].filter(isLand).length === 1)
    .map((e) => {
      const p = topo.edgePos[e];
      return { e, a: Math.atan2(p.y - mid.y, p.x - mid.x), d: Math.hypot(p.x - mid.x, p.y - mid.y) };
    });
  if (outerOnly) {
    const far = Math.max(...coastal.map((c) => c.d));
    coastal = coastal.filter((c) => c.d > far * 0.6);
  }
  const ring = coastal.sort((x, y) => x.a - y.a).map((x) => x.e);
  const count = Math.min(PORT_TYPES.length, Math.floor(ring.length / 3));
  const types = shuffle(PORT_TYPES, rng);
  const ports: Port[] = [];
  const offset = randInt(rng, ring.length);
  for (let k = 0; k < count; k++) {
    ports.push({ edge: ring[(offset + Math.floor((k * ring.length) / count)) % ring.length], type: types[k] as Resource | 'any' });
  }
  return ports;
}

function generateTreasureBoard(rng: Rng, spec: MapSpec): GeneratedBoard {
  const cells = spec.cells!();
  const ids = cells.map((c) => hexId(c.q, c.r));
  const topo = topologyFor(ids);
  const home = cells.map((c, i) => (c.kind === 'h' ? i : -1)).filter((i) => i >= 0);
  const slots = cells.map((c, i) => (c.kind === 't' ? i : -1)).filter((i) => i >= 0);
  const terrain = new Map<number, Terrain>();
  // home island: 4 forest, 3 hills, 3 mountains, 4 fields, 4 pasture, 1 desert
  const homePool = shuffle<Terrain>([...Array<Terrain>(4).fill('wood'), ...Array<Terrain>(3).fill('brick'), ...Array<Terrain>(3).fill('ore'), ...Array<Terrain>(4).fill('wheat'), ...Array<Terrain>(4).fill('sheep'), 'desert'], rng);
  home.forEach((i, k) => terrain.set(i, homePool[k]));
  const homeLand = home.filter((i) => terrain.get(i) !== 'desert');
  const homeNumbers = placeNumbers(rng, homeLand.map((i) => ids[i]), topo, NUMBER_BAG);
  const numberOf = new Map<number, number>();
  homeLand.forEach((i, k) => numberOf.set(i, homeNumbers[k]));
  // treasure islands: 1 forest, 2 hills, 2 mountains, 2 fields, 1 pasture, 2 deserts, 2 gold fields, 3 sea, face down
  const slotPool = shuffle<Terrain>(['wood', 'brick', 'brick', 'ore', 'ore', 'wheat', 'wheat', 'sheep', 'desert', 'desert', 'gold', 'gold', 'sea', 'sea', 'sea'], rng);
  slots.forEach((i, k) => terrain.set(i, slotPool[k]));
  const tokens = shuffle([2, 3, 4, 4, 5, 6, 9, 10, 10, 11], rng);
  let t = 0;
  for (const i of slots) if (terrain.get(i) !== 'desert' && terrain.get(i) !== 'sea') numberOf.set(i, tokens[t++]);
  const tiles: Tile[] = cells.map((c, i) => ({
    id: ids[i],
    q: c.q,
    r: c.r,
    terrain: c.kind === 's' ? 'sea' : terrain.get(i)!,
    number: numberOf.get(i) ?? null,
    ...(c.kind === 'h' ? { start: true } : {}),
    ...(c.kind === 't' ? { hidden: true } : {}),
  }));
  // 20 treasure tokens, 4 of each reward: 15 on the board, 5 in the stack
  const kinds = shuffle<TreasureKind>((['any1', 'basic1', 'any2', 'build', 'dev'] as TreasureKind[]).flatMap((k) => Array<TreasureKind>(4).fill(k)), rng);
  const treasures: Record<string, TreasureKind> = {};
  TREASURE_SPOTS.forEach(([x, y], k) => {
    const v = topo.vertices.reduce((best, c) => (Math.hypot(topo.vertexPos[c].x - x, topo.vertexPos[c].y - y) < Math.hypot(topo.vertexPos[best].x - x, topo.vertexPos[best].y - y) ? c : best));
    treasures[v] = kinds[k];
  });
  const homeIds = new Set(home.map((i) => ids[i]));
  const ports = placePorts(rng, cells.map((c) => [c.q, c.r] as [number, number]), topo, (h) => homeIds.has(h), false);
  return { tiles, ports, robber: ids[home.find((i) => terrain.get(i) === 'desert')!], pirate: TREASURE_PIRATE, treasures, treasureSupply: kinds.slice(15) };
}

export function generateBoard(rng: Rng, mapId: string = DEFAULT_MAP): GeneratedBoard {
  const spec = MAPS.find((m) => m.id === mapId) ?? MAPS[0];
  if (spec.cells) return generateTreasureBoard(rng, spec);
  const coords = spec.coords();
  const ids = coords.map(([q, r]) => hexId(q, r));
  const topo = topologyFor(ids);
  const producing = coords.length - spec.deserts;
  const terrains = shuffle<Terrain>([...PRODUCING.slice(0, producing), ...Array<Terrain>(spec.deserts).fill('desert')], rng);

  const landIdx = terrains.map((t, i) => (t === 'desert' ? -1 : i)).filter((i) => i >= 0);
  const numbers = placeNumbers(rng, landIdx.map((i) => ids[i]), topo);

  const tiles: Tile[] = coords.map(([q, r], i) => {
    const k = landIdx.indexOf(i);
    return { id: ids[i], q, r, terrain: terrains[i], number: k >= 0 ? numbers[k] : null };
  });
  const robber = tiles.find((t) => t.terrain === 'desert')!.id;
  const ports = placePorts(rng, coords, topo, () => true, !!spec.outerHarboursOnly);
  return { tiles, ports, robber, pirate: null };
}

export function generateDevDeck(rng: Rng): DevCard[] {
  return shuffle(DEV_DECK, rng);
}
