import type { EdgeId, HexId, VertexId } from './types.ts';

/** Pointy-top axial hex directions; edge i of a hex faces HEX_DIRS[i]. */
export const HEX_DIRS: readonly [number, number][] = [
  [1, 0], // E
  [1, -1], // NE
  [0, -1], // NW
  [-1, 0], // W
  [-1, 1], // SW
  [0, 1], // SE
];

export const hexId = (q: number, r: number): HexId => `${q},${r}`;
export const parseHex = (id: HexId): [number, number] => {
  const [q, r] = id.split(',').map(Number);
  return [q, r];
};

/** Hexes of the standard board (radius 2), in a fixed order. */
export function standardHexCoords(radius = 2): [number, number][] {
  const out: [number, number][] = [];
  for (let r = -radius; r <= radius; r++) {
    for (let q = -radius; q <= radius; q++) {
      if (Math.abs(q + r) <= radius) out.push([q, r]);
    }
  }
  return out;
}

/** Hexes of a parallelogram, `cols` wide and `rows` tall. */
export function parallelogramHexCoords(cols: number, rows: number): [number, number][] {
  const out: [number, number][] = [];
  for (let r = 0; r < rows; r++) for (let q = 0; q < cols; q++) out.push([q, r]);
  return out;
}

const canon = (ids: string[]) => ids.slice().sort().join('|');

/** Corner i of a hex sits between edge i-1 and edge i. */
export function vertexIdOf(q: number, r: number, i: number): VertexId {
  const a = HEX_DIRS[(i + 5) % 6];
  const b = HEX_DIRS[i];
  return canon([hexId(q, r), hexId(q + a[0], r + a[1]), hexId(q + b[0], r + b[1])]);
}
/** Edge i of a hex spans corner i and corner i+1. */
export function edgeIdOf(q: number, r: number, i: number): EdgeId {
  const d = HEX_DIRS[i];
  return canon([hexId(q, r), hexId(q + d[0], r + d[1])]);
}

export interface Point {
  x: number;
  y: number;
}
const SQ3 = Math.sqrt(3);
export function hexCenter(q: number, r: number): Point {
  return { x: SQ3 * (q + r / 2), y: 1.5 * r };
}
export function cornerPoint(q: number, r: number, i: number): Point {
  const c = hexCenter(q, r);
  const a = ((-60 * i + 30) * Math.PI) / 180;
  return { x: c.x + Math.cos(a), y: c.y + Math.sin(a) };
}

export interface Topology {
  hexes: HexId[];
  vertices: VertexId[];
  edges: EdgeId[];
  /** On-board hexes touching a vertex. */
  vertexHexes: Record<VertexId, HexId[]>;
  vertexEdges: Record<VertexId, EdgeId[]>;
  vertexNeighbors: Record<VertexId, VertexId[]>;
  edgeVertices: Record<EdgeId, [VertexId, VertexId]>;
  /** On-board hexes touching an edge (1 = coast, 2 = interior). */
  edgeHexes: Record<EdgeId, HexId[]>;
  hexVertices: Record<HexId, VertexId[]>;
  hexNeighbors: Record<HexId, HexId[]>;
  vertexPos: Record<VertexId, Point>;
  edgePos: Record<EdgeId, Point>;
}

const cache = new Map<string, Topology>();

export function topologyFor(hexIds: readonly HexId[]): Topology {
  const key = hexIds.join(';');
  const hit = cache.get(key);
  if (hit) return hit;
  const onBoard = new Set(hexIds);
  const t: Topology = {
    hexes: [...hexIds],
    vertices: [],
    edges: [],
    vertexHexes: {},
    vertexEdges: {},
    vertexNeighbors: {},
    edgeVertices: {},
    edgeHexes: {},
    hexVertices: {},
    hexNeighbors: {},
    vertexPos: {},
    edgePos: {},
  };
  const addUnique = <T,>(arr: T[], v: T) => {
    if (!arr.includes(v)) arr.push(v);
  };
  for (const id of hexIds) {
    const [q, r] = parseHex(id);
    t.hexVertices[id] = [];
    t.hexNeighbors[id] = [];
    for (const [dq, dr] of HEX_DIRS) {
      const n = hexId(q + dq, r + dr);
      if (onBoard.has(n)) t.hexNeighbors[id].push(n);
    }
    for (let i = 0; i < 6; i++) {
      const v = vertexIdOf(q, r, i);
      const v2 = vertexIdOf(q, r, (i + 1) % 6);
      const e = edgeIdOf(q, r, i);
      if (!t.vertexHexes[v]) {
        t.vertexHexes[v] = [];
        t.vertexEdges[v] = [];
        t.vertexNeighbors[v] = [];
        t.vertexPos[v] = cornerPoint(q, r, i);
        t.vertices.push(v);
      }
      addUnique(t.vertexHexes[v], id);
      t.hexVertices[id].push(v);
      if (!t.edgeVertices[e]) {
        t.edgeVertices[e] = [v, v2];
        t.edgeHexes[e] = [];
        t.edges.push(e);
      }
      addUnique(t.edgeHexes[e], id);
    }
  }
  for (const e of t.edges) {
    const [a, b] = t.edgeVertices[e];
    for (const v of [a, b]) {
      if (!t.vertexHexes[v]) continue;
      addUnique(t.vertexEdges[v], e);
    }
    addUnique(t.vertexNeighbors[a], b);
    addUnique(t.vertexNeighbors[b], a);
    const pa = t.vertexPos[a];
    const pb = t.vertexPos[b];
    t.edgePos[e] = { x: (pa.x + pb.x) / 2, y: (pa.y + pb.y) / 2 };
  }
  cache.set(key, t);
  return t;
}
