import { hexCenter, parseHex, topologyFor, type Card, type Command, type LegalActions, type PlayerView, type Terrain } from '@hexlands/engine';
import { COLOR_HEX, RES_NAME, TRACK_INFO } from './format.ts';
import { fxAge } from './state.ts';

/** [outer rim, inner face], sampled from ui.webp */
const TERRAIN_FILL: Record<Terrain, [string, string]> = {
  wood: ['#2f6e2c', '#469043'],
  brick: ['#a9461f', '#cd6033'],
  sheep: ['#7a9629', '#9ab43c'],
  wheat: ['#d29f2b', '#f1c44c'],
  ore: ['#8c918d', '#b3b6b2'],
  desert: ['#b3a96f', '#d6ce9a'],
  gold: ['#a9770a', '#efc02f'],
  sea: ['#6db6de', '#8cc9ea'],
  fog: ['#8d99a6', '#b4bec8'],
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

/** A city: a little castle with a tall keep, two crenellated towers, a gate and a pennant. */
function castle(color: string): string {
  const dark = shade(color, -0.35);
  const light = shade(color, 0.3);
  const e = (d: string, fill: string) => `<path d="${d}" fill="${fill}" class="piece-edge"/>`;
  // crenellations: a row of small merlons along a top edge starting at (x, y), n of them, `w` wide
  const merlons = (x: number, y: number, n: number, w: number, fill: string) =>
    Array.from({ length: n }, (_, i) => e(`M${x + i * 2 * w} ${y} h${w} v-.045 h-${w} Z`, fill)).join('');
  return [
    // curtain wall (front and right side)
    e('M-.3 .16 L-.3 -.04 L.08 -.04 L.08 .16 Z', color),
    e('M.08 .16 L.08 -.04 L.32 -.12 L.32 .08 Z', dark),
    merlons(-.3, -.04, 3, .06, color),
    // keep: tall central block with a roof ledge
    e('M-.12 -.04 L-.12 -.3 L.06 -.3 L.06 -.04 Z', color),
    e('M.06 -.04 L.06 -.3 L.19 -.35 L.19 -.09 Z', dark),
    e('M-.12 -.3 L.01 -.35 L.19 -.35 L.06 -.3 Z', light),
    merlons(-.12, -.3, 2, .045, color),
    // left tower
    e('M-.36 .16 L-.36 -.17 L-.2 -.17 L-.2 .16 Z', color),
    e('M-.36 -.17 L-.28 -.2 L-.12 -.2 L-.2 -.17 Z', light),
    merlons(-.36, -.17, 2, .04, color),
    // right tower, at the front corner of the side wall
    e('M.2 .1 L.2 -.2 L.34 -.25 L.34 .05 Z', dark),
    e('M.06 .16 L.06 -.14 L.2 -.2 L.2 .1 Z', color),
    e('M.06 -.14 L.2 -.2 L.34 -.25 L.2 -.2 Z', light),
    // gate and windows
    e('M-.1 .16 V.04 Q-.05 -.03 0 .04 V.16 Z', '#111'),
    e('M-.075 -.16 v.07 h.03 v-.07 Z', '#111'),
    // pennant on the keep
    `<path d="M.01 -.35 V-.5" stroke="#3a2a14" stroke-width=".018" fill="none"/>`,
    e('M.01 -.5 L.14 -.46 L.01 -.42 Z', color),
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
  gold: 'Gold field',
  sea: 'Sea',
  fog: 'Undiscovered: sail next to it to lift the fog',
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
  /** A knight or ship picked on the board: its destinations are highlighted. */
  select?: { kind: 'knight' | 'ship' | 'inventor'; from: string } | null;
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
  const landTiles = view.tiles.filter((t) => t.terrain !== 'sea');
  // open water on Seafarers maps: a paler hex, so the sailable area shows
  for (const tile of view.tiles) if (tile.terrain === 'sea') out.push(`<polygon points="${hexPts(tile.id)}" class="sea-hex"/>`);
  for (const cls of ['shallow', 'surf', 'beach']) for (const tile of landTiles) out.push(`<polygon points="${hexPts(tile.id)}" class="${cls}"/>`);
  out.push('</g>');

  // tiles
  for (const tile of landTiles) {
    const c = centerOf(tile);
    const [rim, face] = TERRAIN_FILL[tile.terrain];
    const flash = opts.flash.has(tile.id) ? ' flash' : '';
    out.push(`<g class="tile${flash}" data-hex="${tile.id}" data-terrain="${tile.terrain}"><title>${TERRAIN_LABEL[tile.terrain]}${tile.terrain === 'desert' ? ' (produces nothing)' : tile.terrain === 'gold' ? ` – pays any one resource of your choice${tile.number !== null ? `, rolled on ${tile.number}` : ''}` : ` – produces ${RES_NAME[tile.terrain as Card]}${tile.number !== null ? `, rolled on ${tile.number}` : ''}`}${opts.flash.has(tile.id) ? ' (just produced)' : ''}</title><polygon points="${hexPts(tile.id, 0.97, c)}" fill="${rim}" class="tile-poly"/>`);
    const facePts = hexPts(tile.id, 0.86, c);
    const xs = facePts.split(' ').map((p) => Number(p.split(',')[0]));
    const ys = facePts.split(' ').map((p) => Number(p.split(',')[1]));
    const clip = `clip-${tile.id.replace(/[^0-9a-z]/gi, '_')}`;
    out.push(`<polygon points="${facePts}" fill="${face}" class="tile-face"/>`);
    out.push(`<clipPath id="${clip}"><polygon points="${facePts}"/></clipPath>`);
    if (tile.terrain === 'fog') {
      // undiscovered: drifting fog over the sea
      out.push(`<g clip-path="url(#${clip})"><polygon points="${facePts}" class="fog-face"/><ellipse cx="${f(c.x - 0.3)}" cy="${f(c.y - 0.2)}" rx=".5" ry=".2" class="fog-cloud"/><ellipse cx="${f(c.x + 0.28)}" cy="${f(c.y + 0.05)}" rx=".55" ry=".22" class="fog-cloud"/><ellipse cx="${f(c.x - 0.1)}" cy="${f(c.y + 0.35)}" rx=".5" ry=".18" class="fog-cloud"/><text x="${f(c.x)}" y="${f(c.y + 0.12)}" class="fog-q">?</text></g>`);
    } else if (tile.terrain === 'gold') {
      // a gold field is drawn rather than illustrated: a glittering rock with nuggets
      const nug = [[-0.42, -0.2, 0.17], [0.38, -0.3, 0.13], [-0.1, 0.52, 0.15], [0.45, 0.32, 0.18], [-0.5, 0.35, 0.11]]
        .map(([dx, dy, r]) => `<path d="M${f(c.x + dx)} ${f(c.y + dy - r)} L${f(c.x + dx + r)} ${f(c.y + dy)} L${f(c.x + dx)} ${f(c.y + dy + r * 0.8)} L${f(c.x + dx - r)} ${f(c.y + dy)} Z" class="nugget"/>`).join('');
      out.push(`<g clip-path="url(#${clip})"><polygon points="${facePts}" class="gold-face"/>${nug}</g>`);
    } else {
      out.push(`<image href="${TERRAIN_IMG(tile.terrain)}" x="${f(Math.min(...xs))}" y="${f(Math.min(...ys))}" width="${f(Math.max(...xs) - Math.min(...xs))}" height="${f(Math.max(...ys) - Math.min(...ys))}" preserveAspectRatio="xMidYMid slice" clip-path="url(#${clip})" class="tile-img"/>`);
    }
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

  // ships: a hull lying along the edge, with a little sail
  for (const [edge, owner] of Object.entries(view.ships ?? {})) {
    const [a, b] = topo.edgeVertices[edge];
    const pa = topo.vertexPos[a];
    const pb = topo.vertexPos[b];
    const m = topo.edgePos[edge];
    let ang = (Math.atan2(pb.y - pa.y, pb.x - pa.x) * 180) / Math.PI;
    if (ang > 90) ang -= 180;
    if (ang < -90) ang += 180;
    const color = colorOf(owner);
    const popAt = fxAge(opts.fx?.built[`e:${edge}`], 900);
    out.push(`<g class="ship" transform="translate(${f(m.x)} ${f(m.y)})"><title>${ownerName(owner)}'s ship</title><g${popAt === null ? '' : ` class="pop" style="animation-delay:-${popAt}ms"`}><g transform="rotate(${f(ang)})"><path d="M-.3 -.02 L.3 -.02 L.2 .1 L-.2 .1 Z" fill="${color}" class="piece-edge"/><path d="M-.3 -.02 L.3 -.02 L.28 .02 L-.28 .02 Z" fill="${shade(color, 0.35)}" class="piece-edge"/></g><path d="M0 -.04 V-.34" class="mast"/><path d="M.02 -.33 Q.2 -.2 .02 -.07 Z" fill="#fbfaf5" class="piece-edge"/><path d="M-.02 -.3 Q-.14 -.2 -.02 -.1 Z" fill="#e6e2d2" class="piece-edge"/></g></g>`);
  }

  // city walls: a ring of stone under the city
  for (const vertex of Object.keys(view.walls ?? {})) {
    const p = topo.vertexPos[vertex];
    out.push(`<g transform="translate(${f(p.x)} ${f(p.y + 0.04)})" class="wall"><title>City wall: +2 cards before a 7 makes you discard</title><ellipse rx=".4" ry=".27" class="wall-ring"/><ellipse rx=".4" ry=".27" class="wall-crenel"/></g>`);
  }

  // buildings
  for (const [vertex, b] of Object.entries(view.buildings)) {
    const p = topo.vertexPos[vertex];
    const color = colorOf(b.owner);
    const body = b.kind === 'city' ? castle(color) : house(color, 1.25);
    const popAt = fxAge(opts.fx?.built[`v:${vertex}:${b.kind}`], 900);
    out.push(`<g transform="translate(${f(p.x)} ${f(p.y)})" class="building ${b.kind}"><title>${ownerName(b.owner)}'s ${b.kind}</title><g${popAt === null ? '' : ` class="pop" style="animation-delay:-${popAt}ms"`}>${body}</g></g>`);
  }

  // treasure tokens lying on corners next to the fog: whoever builds a ship or road beside one takes it
  for (const v of Object.keys(view.treasures ?? {})) {
    const p = topo.vertexPos[v];
    out.push(`<g class="chest" transform="translate(${f(p.x)} ${f(p.y - 0.02)})"><title>Treasure: build a ship or road next to this corner to claim it</title><ellipse cx="0" cy=".13" rx=".2" ry=".05" class="chest-shadow"/><rect x="-.16" y="-.05" width=".32" height=".19" rx=".03" class="chest-box"/><path d="M-.16 -.05 Q0 -.22 .16 -.05 Z" class="chest-lid"/><rect x="-.03" y="0" width=".06" height=".09" class="chest-lock"/></g>`);
  }

  // the merchant piece, on its hex
  if (view.merchant) {
    const tile = view.tiles.find((t) => t.id === view.merchant!.hex)!;
    const c = hexCenter(tile.q, tile.r);
    const color = colorOf(view.merchant.player);
    out.push(`<g class="merchant" transform="translate(${f(c.x + 0.5)} ${f(c.y + 0.0)})"><title>The merchant: ${ownerName(view.merchant.player)} trades this hex's resource 2:1 and scores a point</title><ellipse cx="0" cy=".3" rx=".16" ry=".045" class="robber-shadow"/><path d="M-.13 .3 L-.09 0 L.09 0 L.13 .3 Z" fill="${color}" class="piece-edge"/><circle cx="0" cy="-.1" r=".1" fill="#f2d3a8" class="piece-edge"/><path d="M-.15 -.14 L0 -.3 L.15 -.14 Z" fill="${shade(color, -0.3)}" class="piece-edge"/><circle cx=".13" cy=".12" r=".07" fill="#ffd54a" class="piece-edge"/></g>`);
  }

  // metropolises: a banner above the city in the track's colour
  for (const [track, m] of Object.entries(view.metropolis ?? {})) {
    if (!m) continue;
    const p = topo.vertexPos[m.vertex];
    const info = TRACK_INFO[track as keyof typeof TRACK_INFO];
    out.push(`<g transform="translate(${f(p.x + 0.12)} ${f(p.y - 0.3)})" class="metropolis"><title>${info.name} metropolis (+2 points)</title><path d="M0 .2 V-.12" class="mast"/><path d="M0 -.12 H.22 L.16 -.05 L.22 .02 H0 Z" fill="${info.color}" class="piece-edge"/></g>`);
  }

  // knights: shields with chevrons for their strength; dim and dashed while inactive
  for (const [vertex, k] of Object.entries(view.knights ?? {})) {
    const p = topo.vertexPos[vertex];
    const color = colorOf(k.owner);
    const sel = opts.select?.kind === 'knight' && opts.select.from === vertex;
    const chev = Array.from({ length: k.level }, (_, i) => `<path d="M-.07 ${f(0.03 - i * 0.07 + 0.0)} L0 ${f(-0.03 - i * 0.07)} L.07 ${f(0.03 - i * 0.07)}" class="chevron"/>`).join('');
    const popAt = fxAge(opts.fx?.built[`k:${vertex}`], 900);
    out.push(`<g transform="translate(${f(p.x)} ${f(p.y)})" class="knight ${k.active ? 'on' : 'off'}${sel ? ' selected' : ''}" data-level="${k.level}"><title>${ownerName(k.owner)}'s ${['', 'basic', 'strong', 'mighty'][k.level]} knight (${k.active ? 'active' : 'inactive'})</title><g${popAt === null ? '' : ` class="pop" style="animation-delay:-${popAt}ms"`}><path d="M-.17 -.2 H.17 V.02 Q.17 .17 0 .26 Q-.17 .17 -.17 .02 Z" fill="${k.active ? color : shade(color, 0.5)}" class="shield"/>${chev}</g></g>`);
  }

  // robber
  if (view.robber) {
    const tile = view.tiles.find((t) => t.id === view.robber)!;
    const c = hexCenter(tile.q, tile.r);
    const dropAt = fxAge(opts.fx?.robber, 900);
    out.push(`<g class="robber" transform="translate(${f(c.x - 0.5)} ${f(c.y + 0.02)})"><title>The robber: blocks this tile's production</title><g${dropAt === null ? '' : ` class="drop" style="animation-delay:-${dropAt}ms"`}><ellipse cx="0" cy=".3" rx=".18" ry=".05" class="robber-shadow"/><path d="M-.15 .3 Q-.18 .03 -.08 -.02 L.08 -.02 Q.18 .03 .15 .3 Z" class="stone"/><ellipse cx="0" cy="-.02" rx=".11" ry=".04" class="stone"/><circle cx="0" cy="-.16" r=".11" class="stone"/><ellipse cx="-.04" cy="-.2" rx=".035" ry=".025" class="stone-shine"/><path d="M-.1 .26 Q-.12 .06 -.06 .02" class="stone-shine-line"/></g></g>`);
  }

  // pirate
  if (view.pirate) {
    const tile = view.tiles.find((t) => t.id === view.pirate)!;
    const c = hexCenter(tile.q, tile.r);
    out.push(`<g class="pirate" transform="translate(${f(c.x)} ${f(c.y)})"><title>The pirate: ships next to it cannot be built or moved, and its owner may rob them</title><ellipse cx="0" cy=".3" rx=".42" ry=".07" class="wake"/><path d="M-.38 .02 L.38 .02 L.26 .22 L-.26 .22 Z" class="pirate-hull"/><path d="M0 -.5 V.03" class="mast"/><path d="M.02 -.46 Q.3 -.25 .02 -.04 Z" class="pirate-sail"/><path d="M-.02 -.42 Q-.2 -.26 -.02 -.1 Z" class="pirate-sail"/><circle cx=".13" cy="-.22" r=".04" class="skull"/></g>`);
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
      const sea = view.tiles.find((t) => t.id === c.hex)?.terrain === 'sea';
      targets.push(`<circle cx="${f(cc.x)}" cy="${f(cc.y)}" r="0.62" class="target ${sea ? 'pirate-target' : 'robber-target'}" ${attr(c)}><title>Move the ${sea ? 'pirate' : 'robber'} here</title></circle>`);
    } else if (c.type === 'BuildShip' || (c.type === 'MoveShip' && opts.select?.kind === 'ship' && opts.select.from === c.from)) {
      const [a, b] = topo.edgeVertices[c.type === 'BuildShip' ? c.edge : c.to];
      const pa = topo.vertexPos[a];
      const pb = topo.vertexPos[b];
      targets.push(`<line x1="${f(pa.x)}" y1="${f(pa.y)}" x2="${f(pb.x)}" y2="${f(pb.y)}" class="target ship-target" ${attr(c)}><title>${c.type === 'BuildShip' ? 'Build ship' : 'Move the ship here'}</title></line>`);
    } else if (c.type === 'HireKnight') {
      const p = topo.vertexPos[c.vertex];
      targets.push(`<circle cx="${f(p.x)}" cy="${f(p.y)}" r="0.24" class="target knight-target" ${attr(c)}><title>Hire a knight</title></circle>`);
    } else if (c.type === 'MoveKnight' && opts.select?.kind === 'knight' && opts.select.from === c.from) {
      const p = topo.vertexPos[c.to];
      const push = !!view.knights?.[c.to];
      targets.push(`<circle cx="${f(p.x)}" cy="${f(p.y)}" r="0.26" class="target knight-dest${push ? ' push' : ''}" ${attr(c)}><title>${push ? 'Push the weaker knight off and take its place' : 'Move the knight here'}</title></circle>`);
    } else if (c.type === 'BuildWall') {
      const p = topo.vertexPos[c.vertex];
      targets.push(`<circle cx="${f(p.x)}" cy="${f(p.y + 0.04)}" r="0.42" class="target wall-target" ${attr(c)}><title>Build a city wall (2 🧱)</title></circle>`);
    }
  }
  // answers to decisions and progress cards that point at a spot on the board
  const spot = (cx: number, cy: number, r: number, cls: string, c: Command, tip: string) => targets.push(`<circle cx="${f(cx)}" cy="${f(cy)}" r="${r}" class="target ${cls}" ${attr(c)}><title>${tip}</title></circle>`);
  for (const c of legal.commands) {
    if (c.type === 'PlaceKnight') spot(topo.vertexPos[c.vertex].x, topo.vertexPos[c.vertex].y, 0.26, 'knight-dest', c, 'Set the knight down here');
    else if (c.type === 'GiveKnight') spot(topo.vertexPos[c.vertex].x, topo.vertexPos[c.vertex].y, 0.3, 'knight-dest push', c, 'Give up this knight');
    else if (c.type === 'LoseCity') spot(topo.vertexPos[c.vertex].x, topo.vertexPos[c.vertex].y, 0.4, 'knight-dest push', c, 'This city falls back to a settlement');
    else if (c.type === 'ChooseMetropolis') spot(topo.vertexPos[c.vertex].x, topo.vertexPos[c.vertex].y, 0.4, 'city-target', c, 'Make this city the metropolis');
    else if (c.type === 'PlayProgress' && c.card === 'engineer' && c.vertex) spot(topo.vertexPos[c.vertex].x, topo.vertexPos[c.vertex].y + 0.04, 0.42, 'wall-target', c, 'Wall this city for free');
    else if (c.type === 'PlayProgress' && c.card === 'intrigue' && c.vertex) spot(topo.vertexPos[c.vertex].x, topo.vertexPos[c.vertex].y, 0.3, 'knight-dest push', c, 'Push this knight off');
    else if (c.type === 'PlayProgress' && c.card === 'merchant' && c.hexes) {
      const [q, r] = parseHex(c.hexes[0]);
      const cc = hexCenter(q, r);
      spot(cc.x, cc.y, 0.62, 'robber-target', c, 'Place the merchant here');
    } else if (c.type === 'PlayProgress' && c.card === 'diplomat' && c.edge) {
      const [a, b] = topo.edgeVertices[c.edge];
      const pa = topo.vertexPos[a];
      const pb = topo.vertexPos[b];
      targets.push(`<line x1="${f(pa.x)}" y1="${f(pa.y)}" x2="${f(pb.x)}" y2="${f(pb.y)}" class="target ship-target push" ${attr(c)}><title>Remove this open road or ship</title></line>`);
    }
  }
  // Inventor: pick two numbered hexes to swap
  const inv = legal.parameterized.find((x) => x.type === 'Inventor');
  if (inv && inv.type === 'Inventor') {
    for (const h of inv.hexes) {
      const [q, r] = parseHex(h);
      const cc = hexCenter(q, r);
      const on = opts.select?.kind === 'inventor' && opts.select.from === h;
      targets.push(`<circle cx="${f(cc.x)}" cy="${f(cc.y)}" r="0.5" class="target select-target${on ? ' on' : ''}" data-select='${JSON.stringify({ kind: 'inventor', from: h })}'><title>Swap this number${opts.select?.kind === 'inventor' ? '' : ': pick two hexes'}</title></circle>`);
    }
  }
  // pick a ship or knight first, then click where it should go
  const pickable = (kind: 'ship' | 'knight', from: string) => `data-select='${JSON.stringify({ kind, from })}'`;
  const shipsMovable = new Set(legal.commands.filter((c) => c.type === 'MoveShip').map((c) => (c as { from: string }).from));
  for (const from of shipsMovable) {
    const m = topo.edgePos[from];
    const on = opts.select?.kind === 'ship' && opts.select.from === from;
    targets.push(`<circle cx="${f(m.x)}" cy="${f(m.y - 0.1)}" r="0.3" class="target select-target${on ? ' on' : ''}" ${pickable('ship', from)}><title>Move this ship</title></circle>`);
  }
  const knightActs = new Set(legal.commands.filter((c) => ['MoveKnight', 'ActivateKnight', 'PromoteKnight', 'ChaseRobber'].includes(c.type)).map((c) => (c as { from?: string; vertex?: string }).from ?? (c as { vertex: string }).vertex));
  for (const v of knightActs) {
    const p = topo.vertexPos[v];
    const on = opts.select?.kind === 'knight' && opts.select.from === v;
    targets.push(`<circle cx="${f(p.x)}" cy="${f(p.y)}" r="0.3" class="target select-target${on ? ' on' : ''}" ${pickable('knight', v)}><title>Select this knight</title></circle>`);
  }
  out.push(`<g class="targets">${targets.join('')}</g>`);
  out.push('</svg>');
  return out.join('');
}

function stripPlayer(c: Command): Record<string, unknown> {
  const { player: _p, ...rest } = c as unknown as Record<string, unknown>;
  return rest;
}
