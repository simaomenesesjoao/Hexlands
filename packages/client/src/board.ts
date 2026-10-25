import { hexCenter, parseHex, topologyFor, type Command, type LegalActions, type PlayerView, type Terrain } from '@hexlands/engine';
import { COLOR_HEX, RES_NAME } from './format.ts';
import { fxAge } from './state.ts';

/** [outer rim, inner face], sampled from ui.webp */
const TERRAIN_FILL: Record<Terrain, [string, string]> = {
  wood: ['#2f6e2c', '#469043'],
  brick: ['#a9461f', '#cd6033'],
  sheep: ['#7a9629', '#9ab43c'],
  wheat: ['#d29f2b', '#f1c44c'],
  ore: ['#8c918d', '#b3b6b2'],
  desert: ['#b3a96f', '#d6ce9a'],
};

/** Mix a #rrggbb colour towards white (amt > 0) or black (amt < 0). */
function shade(hex: string, amt: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => Math.round(amt > 0 ? v + (255 - v) * amt : v * (1 + amt)));
  return `#${ch.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
}

/** A little 3D house (gable front, side wall, roof), as in ui.webp. Drawn around (0,0), roughly 0.44 wide. */
function house(color: string, k = 1, dx = 0, dy = 0): string {
  const t = (d: string) => `<path transform="translate(${dx} ${dy}) scale(${k})" ${d}/>`;
  return [
    t(`d="M.06 .14 L.06 -.06 L.22 -.12 L.22 .08 Z" fill="${shade(color, -0.35)}" class="piece-edge"`),
    t(`d="M-.2 .14 L-.2 -.06 L-.07 -.2 L.06 -.06 L.06 .14 Z" fill="${color}" class="piece-edge"`),
    t(`d="M-.07 -.2 L.09 -.26 L.22 -.12 L.06 -.06 Z" fill="${shade(color, 0.3)}" class="piece-edge"`),
    t(`d="M-.105 .14 V.075 Q-.07 .03 -.035 .075 V.14 Z" fill="#111"`),
  ].join('');
}

/** Tile illustrations (packages/client/art/make_tiles.py), clipped to the hexagon. */
const TERRAIN_IMG = (t: Terrain) => `/tiles/${t}.png`;
const TERRAIN_LABEL: Record<Terrain, string> = {
  wood: 'Forest',
  brick: 'Hills',
  sheep: 'Pasture',
  wheat: 'Fields',
  ore: 'Mountains',
  desert: 'Desert',
};

const f = (n: number) => n.toFixed(3);
const PIPS: Record<number, number> = { 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 8: 5, 9: 4, 10: 3, 11: 2, 12: 1 };

export interface BoardOptions {
  /** Hexes that just produced resources (highlighted briefly). */
  flash: Set<string>;
  /** Last built things, to mark them. */
  className?: string;
  /** Start times of recent builds and robber moves, to animate them (negative delays keep an animation going across re-renders). */
  fx?: { built: Record<string, number>; robber: number };
}

/** Renders the board as SVG markup. Clickable targets carry `data-cmd` with the command JSON. */
export function renderBoardSvg(view: PlayerView, legal: LegalActions, opts: BoardOptions): string {
  const ids = view.tiles.map((t) => t.id);
  if (ids.length === 0) return '';
  const topo = topologyFor(ids);
  const out: string[] = [];

  // bounds
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const v of topo.vertices) {
    const p = topo.vertexPos[v];
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
  }
  const pad = 1.5;
  const vb = `${f(minX - pad)} ${f(minY - pad)} ${f(maxX - minX + 2 * pad)} ${f(maxY - minY + 2 * pad)}`;
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;

  out.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" class="board-svg" role="img" aria-label="Game board">`);
  out.push(`<rect x="${f(minX - pad)}" y="${f(minY - pad)}" width="${f(maxX - minX + 2 * pad)}" height="${f(maxY - minY + 2 * pad)}" rx="1" class="sea"/>`);

  // island: sandy beach and shallow water behind the tiles
  const hexPts = (id: string, k = 1, c0?: { x: number; y: number }) =>
    topo.hexVertices[id]
      .map((v) => {
        const p = topo.vertexPos[v];
        const c = c0 ?? { x: 0, y: 0 };
        return `${f(c.x + (p.x - c.x) * k)},${f(c.y + (p.y - c.y) * k)}`;
      })
      .join(' ');
  const centerOf = (t: { q: number; r: number }) => hexCenter(t.q, t.r);
  // a wavy coastline: shallow water, a line of surf, then sand (displaced with a turbulence filter)
  out.push('<defs><filter id="coast" x="-10%" y="-10%" width="120%" height="120%"><feTurbulence type="fractalNoise" baseFrequency="1.4" numOctaves="2" seed="7"/><feDisplacementMap in="SourceGraphic" scale="0.2" xChannelSelector="R" yChannelSelector="G"/></filter></defs>');
  out.push('<g filter="url(#coast)">');
  for (const cls of ['shallow', 'surf', 'beach']) for (const tile of view.tiles) out.push(`<polygon points="${hexPts(tile.id)}" class="${cls}"/>`);
  out.push('</g>');

  // tiles
  for (const tile of view.tiles) {
    const c = centerOf(tile);
    const [rim, face] = TERRAIN_FILL[tile.terrain];
    const flash = opts.flash.has(tile.id) ? ' flash' : '';
    out.push(`<g class="tile${flash}" data-hex="${tile.id}" data-terrain="${tile.terrain}"><title>${TERRAIN_LABEL[tile.terrain]}${tile.terrain === 'desert' ? ' (produces nothing)' : ` – produces ${RES_NAME[tile.terrain]}${tile.number !== null ? `, rolled on ${tile.number}` : ''}`}${opts.flash.has(tile.id) ? ' (just produced)' : ''}</title><polygon points="${hexPts(tile.id, 0.97, c)}" fill="${rim}" class="tile-poly"/>`);
    const facePts = hexPts(tile.id, 0.86, c);
    const xs = facePts.split(' ').map((p) => Number(p.split(',')[0]));
    const ys = facePts.split(' ').map((p) => Number(p.split(',')[1]));
    const clip = `clip-${tile.id.replace(/[^0-9a-z]/gi, '_')}`;
    out.push(`<polygon points="${facePts}" fill="${face}" class="tile-face"/>`);
    out.push(`<clipPath id="${clip}"><polygon points="${facePts}"/></clipPath>`);
    out.push(`<image href="${TERRAIN_IMG(tile.terrain)}" x="${f(Math.min(...xs))}" y="${f(Math.min(...ys))}" width="${f(Math.max(...xs) - Math.min(...xs))}" height="${f(Math.max(...ys) - Math.min(...ys))}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${clip})" class="tile-img"/>`);
    out.push(`<polygon points="${facePts}" fill="none" class="tile-edge"/>`);
    if (tile.number !== null) {
      const hot = tile.number === 6 || tile.number === 8;
      out.push(`<rect x="${f(c.x - 0.28)}" y="${f(c.y - 0.08)}" width="0.56" height="0.52" rx="0.07" class="token"/>`);
      out.push(`<text x="${f(c.x)}" y="${f(c.y + 0.26)}" class="token-num${hot ? ' hot' : ''}">${tile.number}</text>`);
      const n = PIPS[tile.number] ?? 0;
      const dots: string[] = [];
      for (let i = 0; i < n; i++) dots.push(`<circle cx="${f(c.x + (i - (n - 1) / 2) * 0.09)}" cy="${f(c.y + 0.355)}" r="0.027" class="${hot ? 'pip hot' : 'pip'}"/>`);
      out.push(dots.join(''));
    }
    out.push('</g>');
  }

  // ports
  for (const port of view.ports) {
    const [a, b] = topo.edgeVertices[port.edge];
    const pa = topo.vertexPos[a];
    const pb = topo.vertexPos[b];
    const m = topo.edgePos[port.edge];
    let dx = m.x - cx;
    let dy = m.y - cy;
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const px = m.x + dx * 1.05;
    const py = m.y + dy * 1.05;
    const label = port.type === 'any' ? '3:1' : `2:1`;
    // wooden docks from both edge vertices toward the ship
    // wooden plank docks from both edge vertices toward the ship
    const dock = (p: { x: number; y: number }) => {
      const x1 = p.x + (px - p.x) * 0.12, y1 = p.y + (py - p.y) * 0.12;
      const x2 = p.x + (px - p.x) * 0.62, y2 = p.y + (py - p.y) * 0.62;
      const seg = `x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}"`;
      return `<line ${seg} class="dock-rail"/><line ${seg} class="dock-plank"/>`;
    };
    out.push(`<g class="port"><title>${port.type === 'any' ? 'Harbour 3:1 – trade any 3 matching cards for 1' : `Harbour 2:1 – trade 2 ${RES_NAME[port.type]} for 1 card`}</title><g class="dock">${dock(pa)}${dock(pb)}</g>`);
    const mark = port.type === 'any' ? '<text x="0" y="-.17" class="port-any">?</text>' : `<image href="/tiles/sail-${port.type}.png" x="-.13" y="-.4" width=".26" height=".26"/>`;
    out.push(`<g transform="translate(${f(px)} ${f(py)}) scale(1.3)"><ellipse cx="0" cy=".22" rx=".36" ry=".06" class="wake"/><path d="M-.33 .05 L.33 .05 L.25 .2 Q0 .25 -.25 .2 Z" class="hull"/><path d="M-.31 .05 L.31 .05 L.29 .09 L-.29 .09 Z" class="hull-trim"/><path d="M0 -.52 V.05" class="mast"/><path d="M0 -.52 L.18 -.49 L0 -.46 Z" class="pennant"/><path d="M-.24 -.42 Q0 -.47 .24 -.42 Q.3 -.18 .24 .02 Q0 .06 -.24 .02 Q-.3 -.18 -.24 -.42 Z" class="sail"/>${mark}<text x="0" y="-.03" class="port-ratio">${label}</text></g></g>`);
  }

  const ownerName = (id: string) => view.players.find((p) => p.id === id)?.name ?? id;
  const colorOf = (id: string) => COLOR_HEX[view.players.find((p) => p.id === id)?.color ?? 'gray'];

  // roads
  for (const [edge, owner] of Object.entries(view.roads)) {
    const [a, b] = topo.edgeVertices[edge];
    const pa = topo.vertexPos[a];
    const pb = topo.vertexPos[b];
    const x1 = pa.x + (pb.x - pa.x) * 0.14, y1 = pa.y + (pb.y - pa.y) * 0.14;
    const x2 = pb.x + (pa.x - pb.x) * 0.14, y2 = pb.y + (pa.y - pb.y) * 0.14;
    const popAt = fxAge(opts.fx?.built[`e:${edge}`], 900);
    const wrapOpen = popAt === null ? '' : `<g class="pop" style="animation-delay:-${popAt}ms">`;
    // a 3D bar: the top face, and the same shape shifted down in darker colour as its side
    const len = Math.hypot(x2 - x1, y2 - y1) || 1;
    const nx = (-(y2 - y1) / len) * 0.075, ny = ((x2 - x1) / len) * 0.075;
    const quad = (dy: number) => [[x1 + nx, y1 + ny], [x2 + nx, y2 + ny], [x2 - nx, y2 - ny], [x1 - nx, y1 - ny]].map(([x, y]) => `${f(x)},${f(y + dy)}`).join(' ');
    const color = colorOf(owner);
    out.push(`${wrapOpen}<g class="road"><polygon points="${quad(0.07)}" fill="${shade(color, -0.4)}" class="piece-edge"/><polygon points="${quad(0)}" fill="${shade(color, 0.12)}" class="piece-edge"/><title>${ownerName(owner)}'s road</title></g>${popAt === null ? '' : '</g>'}`);
  }

  // buildings
  for (const [vertex, b] of Object.entries(view.buildings)) {
    const p = topo.vertexPos[vertex];
    const color = colorOf(b.owner);
    const body = b.kind === 'city' ? house(color, 1.05, -0.16, -0.08) + house(color, 1.45, 0.08, 0.04) : house(color, 1.25);
    const popAt = fxAge(opts.fx?.built[`v:${vertex}:${b.kind}`], 900);
    out.push(`<g transform="translate(${f(p.x)} ${f(p.y)})" class="building ${b.kind}"><title>${ownerName(b.owner)}'s ${b.kind}</title><g${popAt === null ? '' : ` class="pop" style="animation-delay:-${popAt}ms"`}>${body}</g></g>`);
  }

  // robber
  if (view.robber) {
    const tile = view.tiles.find((t) => t.id === view.robber)!;
    const c = hexCenter(tile.q, tile.r);
    const dropAt = fxAge(opts.fx?.robber, 900);
    out.push(`<g class="robber" transform="translate(${f(c.x - 0.5)} ${f(c.y + 0.02)})"><title>The robber: blocks this tile's production</title><g${dropAt === null ? '' : ` class="drop" style="animation-delay:-${dropAt}ms"`}><ellipse cx="0" cy=".3" rx=".18" ry=".05" class="robber-shadow"/><path d="M-.15 .3 Q-.18 .03 -.08 -.02 L.08 -.02 Q.18 .03 .15 .3 Z" class="stone"/><ellipse cx="0" cy="-.02" rx=".11" ry=".04" class="stone"/><circle cx="0" cy="-.16" r=".11" class="stone"/><ellipse cx="-.04" cy="-.2" rx=".035" ry=".025" class="stone-shine"/><path d="M-.1 .26 Q-.12 .06 -.06 .02" class="stone-shine-line"/></g></g>`);
  }

  // clickable targets (from the server's list of legal commands)
  const targets: string[] = [];
  const attr = (c: Command) => `data-cmd='${JSON.stringify(stripPlayer(c)).replace(/'/g, '&#39;')}'`;
  for (const c of legal.commands) {
    if (c.type === 'BuildRoad') {
      const [a, b] = topo.edgeVertices[c.edge];
      const pa = topo.vertexPos[a];
      const pb = topo.vertexPos[b];
      targets.push(`<line x1="${f(pa.x)}" y1="${f(pa.y)}" x2="${f(pb.x)}" y2="${f(pb.y)}" class="target road-target" ${attr(c)}><title>Build road</title></line>`);
    } else if (c.type === 'BuildSettlement') {
      const p = topo.vertexPos[c.vertex];
      targets.push(`<circle cx="${f(p.x)}" cy="${f(p.y)}" r="0.24" class="target settle-target" ${attr(c)}><title>Build settlement</title></circle>`);
    } else if (c.type === 'BuildCity') {
      const p = topo.vertexPos[c.vertex];
      targets.push(`<circle cx="${f(p.x)}" cy="${f(p.y)}" r="0.4" class="target city-target" ${attr(c)}><title>Upgrade to city</title></circle>`);
    } else if (c.type === 'MoveRobber') {
      const [q, r] = parseHex(c.hex);
      const cc = hexCenter(q, r);
      targets.push(`<circle cx="${f(cc.x)}" cy="${f(cc.y)}" r="0.62" class="target robber-target" ${attr(c)}><title>Move the robber here</title></circle>`);
    }
  }
  out.push(`<g class="targets">${targets.join('')}</g>`);
  out.push('</svg>');
  return out.join('');
}

function stripPlayer(c: Command): Record<string, unknown> {
  const { player: _p, ...rest } = c as unknown as Record<string, unknown>;
  return rest;
}
