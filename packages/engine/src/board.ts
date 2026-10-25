import { hexId, parallelogramHexCoords, standardHexCoords, topologyFor } from './geometry.ts';
import { hexCenter } from './geometry.ts';
import { shuffle, type Rng, randInt } from './rng.ts';
import type { DevCard, Port, Resource, Terrain, Tile } from './types.ts';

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
];
export const DEFAULT_MAP = 'classic';

export const DEV_DECK: DevCard[] = [
  ...Array<DevCard>(14).fill('knight'),
  ...Array<DevCard>(5).fill('victoryPoint'),
  ...Array<DevCard>(2).fill('roadBuilding'),
  ...Array<DevCard>(2).fill('yearOfPlenty'),
  ...Array<DevCard>(2).fill('monopoly'),
];

export interface GeneratedBoard {
  tiles: Tile[];
  ports: Port[];
  robber: string;
}

export function generateBoard(rng: Rng, mapId: string = DEFAULT_MAP): GeneratedBoard {
  const spec = MAPS.find((m) => m.id === mapId) ?? MAPS[0];
  const coords = spec.coords();
  const ids = coords.map(([q, r]) => hexId(q, r));
  const topo = topologyFor(ids);
  const producing = coords.length - spec.deserts;
  const terrains = shuffle<Terrain>([...PRODUCING.slice(0, producing), ...Array<Terrain>(spec.deserts).fill('desert')], rng);

  const landIdx = terrains.map((t, i) => (t === 'desert' ? -1 : i)).filter((i) => i >= 0);
  // number tokens: the standard 18; a smaller map drops the rarest ones first
  const bag = [...NUMBER_BAG];
  for (const drop of [2, 12, 3, 11]) if (bag.length > producing) bag.splice(bag.indexOf(drop), 1);
  let numbers: number[] = [];
  for (let attempt = 0; attempt < 500; attempt++) {
    numbers = shuffle(bag, rng);
    const byHex = new Map<string, number>();
    landIdx.forEach((hi, k) => byHex.set(ids[hi], numbers[k]));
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

  const tiles: Tile[] = coords.map(([q, r], i) => {
    const k = landIdx.indexOf(i);
    return { id: ids[i], q, r, terrain: terrains[i], number: k >= 0 ? numbers[k] : null };
  });
  const robber = tiles.find((t) => t.terrain === 'desert')!.id;

  // harbours: evenly spaced around the coast (as seen from the middle of the map)
  const centers = coords.map(([q, r]) => hexCenter(q, r));
  const mid = { x: centers.reduce((a, c) => a + c.x, 0) / centers.length, y: centers.reduce((a, c) => a + c.y, 0) / centers.length };
  let coastal = topo.edges
    .filter((e) => topo.edgeHexes[e].length === 1)
    .map((e) => {
      const p = topo.edgePos[e];
      return { e, a: Math.atan2(p.y - mid.y, p.x - mid.x), d: Math.hypot(p.x - mid.x, p.y - mid.y) };
    });
  if (spec.outerHarboursOnly) {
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
  return { tiles, ports, robber };
}

export function generateDevDeck(rng: Rng): DevCard[] {
  return shuffle(DEV_DECK, rng);
}
