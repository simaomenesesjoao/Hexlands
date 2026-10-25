import { describe, expect, it } from 'vitest';
import { generateBoard, hexId, mulberry32, standardHexCoords, topologyFor } from '../src/index.ts';

const ids = standardHexCoords(2).map(([q, r]) => hexId(q, r));

describe('topology', () => {
  const t = topologyFor(ids);
  it('has the standard counts', () => {
    expect(t.hexes).toHaveLength(19);
    expect(t.vertices).toHaveLength(54);
    expect(t.edges).toHaveLength(72);
  });
  it('is consistent', () => {
    for (const v of t.vertices) {
      expect([2, 3]).toContain(t.vertexEdges[v].length);
      expect(t.vertexNeighbors[v].length).toBe(t.vertexEdges[v].length);
    }
    expect(t.edges.filter((e) => t.edgeHexes[e].length === 1)).toHaveLength(30);
    for (const e of t.edges) {
      const [a, b] = t.edgeVertices[e];
      expect(t.vertexNeighbors[a]).toContain(b);
    }
  });
});

describe('board generation', () => {
  for (let seed = 1; seed <= 50; seed++) {
    it(`seed ${seed} is a legal board`, () => {
      const b = generateBoard(mulberry32(seed));
      const count = (f: (x: (typeof b.tiles)[number]) => boolean) => b.tiles.filter(f).length;
      expect(b.tiles).toHaveLength(19);
      expect(count((x) => x.terrain === 'desert')).toBe(1);
      expect(count((x) => x.terrain === 'wood')).toBe(4);
      expect(count((x) => x.terrain === 'brick')).toBe(3);
      expect(count((x) => x.number === 6)).toBe(2);
      expect(count((x) => x.number === 8)).toBe(2);
      expect(count((x) => x.number === 7)).toBe(0);
      expect(b.tiles.find((x) => x.id === b.robber)!.terrain).toBe('desert');
      const topo = topologyFor(ids);
      const num = new Map(b.tiles.map((x) => [x.id, x.number]));
      for (const tile of b.tiles) {
        if (tile.number !== 6 && tile.number !== 8) continue;
        for (const nb of topo.hexNeighbors[tile.id]) expect([6, 8]).not.toContain(num.get(nb));
      }
      expect(b.ports).toHaveLength(9);
      const portVerts = b.ports.flatMap((p) => topo.edgeVertices[p.edge]);
      expect(new Set(portVerts).size).toBe(18); // ports never share a vertex
      for (const p of b.ports) expect(topo.edgeHexes[p.edge]).toHaveLength(1);
      expect(b.ports.filter((p) => p.type === 'any')).toHaveLength(4);
    });
  }
});
