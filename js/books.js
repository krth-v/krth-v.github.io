import * as THREE from 'three';
import { loadRoomTexture } from './utils.js';
import { BOOK_CLOTH } from './bookCloth.js';

// The order matches the cabin GLB's painted-book traversal order: eight books
// on the lower shelf, then nine on the upper shelf. The volumes are untitled
// and open to blank pages.
export const BOOK_LIBRARY = Array.from({ length: 17 }, (_, index) => ({ index }));

// The 4x5 cover atlas is shared by the open-book rig AND the shelf meshes'
// front boards (room.js splits those into a runtime geometry group): both
// sample the same cells through coverAtlasBounds so the flight->rig swap
// shows pixel-identical cover art on either side.
const ATLAS_COLS = 4;
const ATLAS_ROWS = 5;
const ATLAS_INSET = 0.009;
const TIP_ANGLE = THREE.MathUtils.degToRad(12);
// Shelf to desk: the volume slides straight out of the shelf, travels, turns to
// lie cover-up, and comes straight down onto the desk.
const FLIGHT_SECONDS = 1.55;
// The front half (front board and half the pages) turns over the gutter as
// one piece, and the pages then relax into the gutter.
const OPEN_SECONDS = 1.25;
const CLOSE_SECONDS = 1.0;
const RETURN_SECONDS = 1.45;
// How far the volume comes straight out of the shelf before it turns (the
// volumes are 0.46 deep), and how high above the desk it starts its descent.
const PULL_OUT = 0.62;
const DESCENT = 0.46;
// The camera leaves the chair at this point of the flight (main.js), so the
// volume lands and opens in front of it.
const CAMERA_CUE = 0.36;
// Where the open book lies: its head toward the wall at this x, its gutter at
// this z. The closed volume lands to the right of the gutter, in the clear
// strip between the résumé (z >= 0.05) and the MacBook (z <= -0.62); the
// opened left page rests on the résumé's front corner.
const READ_X = -3.72;
const GUTTER_Z = -0.14;

const clamp01 = (value) => Math.max(0, Math.min(1, value));
const ease = (value) => {
  const t = clamp01(value);
  return t * t * (3 - 2 * t);
};
const easeMore = (value) => {
  const t = clamp01(value);
  return t * t * t * (t * (t * 6 - 15) + 10);
};

export function coverAtlasBounds(index) {
  const col = index % ATLAS_COLS;
  const row = Math.floor(index / ATLAS_COLS) % ATLAS_ROWS;
  return {
    u0: col / ATLAS_COLS + ATLAS_INSET,
    u1: (col + 1) / ATLAS_COLS - ATLAS_INSET,
    v0: 1 - (row + 1) / ATLAS_ROWS + ATLAS_INSET,
    v1: 1 - row / ATLAS_ROWS - ATLAS_INSET,
  };
}

function cropGeometryToAtlas(geometry, index) {
  const uv = geometry.getAttribute('uv');
  if (!uv) return;
  if (!geometry.userData.bookBaseUv) {
    geometry.userData.bookBaseUv = new Float32Array(uv.array);
  }
  const base = geometry.userData.bookBaseUv;
  const { u0, u1, v0, v1 } = coverAtlasBounds(index);
  for (let i = 0; i < uv.count; i += 1) {
    uv.setXY(
      i,
      THREE.MathUtils.lerp(u0, u1, base[i * 2]),
      THREE.MathUtils.lerp(v0, v1, base[i * 2 + 1]),
    );
  }
  uv.needsUpdate = true;
}

function makeHingedBox(width, thickness, height) {
  const geometry = new THREE.BoxGeometry(width, thickness, height, 1, 1, 1);
  geometry.translate(width * 0.5, 0, 0);
  return geometry;
}

// Half the text block, hinged at the gutter (x = 0). It is cut across its
// width so the page surface can bend down into the gutter once the book lies
// open; bendBlock moves only the vertices of one face (and the top edges of
// the sides), so the block stays closed.
function makeBlock(width, thickness, height) {
  const geometry = new THREE.BoxGeometry(width, thickness, height, 28, 1, 1);
  geometry.translate(width * 0.5, 0, 0);
  geometry.getAttribute('position').setUsage(THREE.DynamicDrawUsage);
  // The page faces darken softly into the gutter, as an open book does where
  // its pages turn down into the fold (the sides keep their own colour).
  const normal = geometry.getAttribute('normal');
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i += 1) {
    const onPage = Math.abs(normal.getY(i)) > 0.5;
    const u = position.getX(i) / width;
    const shade = onPage ? 0.64 + 0.36 * ease(u / 0.3) : 1;
    colors[i * 3] = shade;
    colors[i * 3 + 1] = shade * (onPage ? 0.985 : 1);
    colors[i * 3 + 2] = shade * (onPage ? 0.95 : 1);
  }
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geometry.userData.rest = Float32Array.from(geometry.getAttribute('position').array);
  geometry.userData.width = width;
  geometry.userData.bend = 0;
  return geometry;
}

// Depth profile of an open page across its width (0 at the gutter, 1 at the
// fore-edge): it dives into the gutter and rounds off a little at the edge.
function pageDip(u) {
  const near = Math.max(0, 1 - u / 0.42);
  return near * near + 0.16 * ease((u - 0.8) / 0.2);
}

function bendBlock(geometry, side, depth) {
  if (geometry.userData.bend === depth) return;
  geometry.userData.bend = depth;
  const position = geometry.getAttribute('position');
  const rest = geometry.userData.rest;
  const width = geometry.userData.width;
  for (let i = 0; i < position.count; i += 1) {
    const x = rest[i * 3];
    const y = rest[i * 3 + 1];
    position.setY(i, y * side > 0 ? y - side * depth * pageDip(x / width) : y);
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
}

// The cloth spine: a curved band from the back board's gutter edge to the
// front board's, bowed outward like a rounded back while the book is closed
// and lying flat under the gutter once it is open. Rebuilt in place as the
// front half turns.
const SPINE_SEGMENTS = 12;
function makeSpineGeometry() {
  const count = SPINE_SEGMENTS * 24;
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(count * 3), 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2).setUsage(THREE.DynamicDrawUsage));
  return geometry;
}

// The shelf volume's own spine, so the rig's spine shows the same painted art
// and raised gilt as the volume it replaces on the desk: a linear fit of the
// spine's atlas UVs across the thickness (u) and along the height (v), the
// spine's outline across the thickness, and its gilt meshes. Measured once per
// volume, in the unit-cube space of its geometry (x thickness, +x the front
// board; y height, +y the head; z depth, +z the spine).
function spineArt(entry) {
  if (entry.spineArt) return entry.spineArt;
  const geometry = entry.mesh.geometry;
  geometry.computeBoundingBox();
  const box = geometry.boundingBox;
  const position = geometry.getAttribute('position');
  const uv = geometry.getAttribute('uv');
  const reach = box.max.z - (box.max.z - box.min.z) * 0.12;
  const BINS = 16;
  const outline = new Array(BINS + 1).fill(null);
  let n = 0, sx = 0, sxx = 0, su = 0, sxu = 0, sy = 0, syy = 0, sv = 0, syv = 0;
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  for (let i = 0; uv && i < position.count; i += 1) {
    const z = position.getZ(i);
    if (z < reach) continue;
    const x = position.getX(i);
    const y = position.getY(i);
    const u = uv.getX(i);
    const v = uv.getY(i);
    n += 1; sx += x; sxx += x * x; su += u; sxu += x * u; sy += y; syy += y * y; sv += v; syv += y * v;
    uMin = Math.min(uMin, u); uMax = Math.max(uMax, u); vMin = Math.min(vMin, v); vMax = Math.max(vMax, v);
    const bin = Math.round(clamp01(x + 0.5) * BINS);
    outline[bin] = outline[bin] === null ? z : Math.max(outline[bin], z);
  }
  // fill the bins the spine does not reach (the board edges) from their neighbours
  for (let pass = 0; pass < BINS; pass += 1) {
    for (let i = 0; i <= BINS; i += 1) {
      if (outline[i] !== null) continue;
      const near = outline[i - 1] ?? outline[i + 1] ?? null;
      if (near !== null) outline[i] = near;
    }
  }
  const slope = (cov, varr) => (Math.abs(varr) > 1e-9 ? cov / varr : 0);
  const bu = n ? slope(sxu - (sx * su) / n, sxx - (sx * sx) / n) : 0;
  const bv = n ? slope(syv - (sy * sv) / n, syy - (sy * sy) / n) : 0;
  const material = Array.isArray(entry.mesh.material) ? entry.mesh.material[0] : entry.mesh.material;
  const gilt = [];
  entry.mesh.traverse((child) => {
    if (child !== entry.mesh && child.isMesh && child.material?.name === 'ghibli_raised_gilt') gilt.push(child);
  });
  entry.spineArt = {
    ok: n > 8,
    u: (x) => THREE.MathUtils.clamp(n ? su / n + bu * (x - sx / n) : 0, uMin, uMax),
    v: (y) => THREE.MathUtils.clamp(n ? sv / n + bv * (y - sy / n) : 0, vMin, vMax),
    surface: (x) => {
      const f = clamp01(x + 0.5) * BINS;
      const i = Math.min(BINS - 1, Math.floor(f));
      const a = outline[i] ?? box.max.z;
      const b = outline[i + 1] ?? a;
      return a + (b - a) * (f - i);
    },
    material,
    gilt,
  };
  return entry.spineArt;
}

function buildOpenRig(root, coverMaterial, pageMaterial, pageBlockMaterial, desk) {
  const rig = new THREE.Group();
  rig.name = 'interactive_open_book';
  // Gutter axis along world x (running away from the seated camera), boards
  // extending toward world -z: the spine edge sits on the reader's LEFT (away
  // from the window wall at z=-2.2) and the front half turns over toward +z,
  // left-to-right like a real book. The rest pose is re-seated per flight so
  // the closed rig overlays the landed volume exactly.
  rig.rotation.y = Math.PI / 2;
  rig.visible = false;
  root.add(rig);

  // Shared finishes. The cloth tint tracks the opened volume's spine cloth
  // (bookCloth.js); board insides never show cover art: only their squares
  // are visible past the pages, and those wear the cloth's turn-ins.
  const clothMaterial = new THREE.MeshStandardMaterial({
    name: 'ghibli_board_cloth',
    color: 0x555555,
    roughness: 0.92,
    metalness: 0,
    envMapIntensity: 0.12,
  });
  clothMaterial.userData.__woodConfigured = true;
  const spineMaterial = clothMaterial.clone();
  spineMaterial.name = 'ghibli_spine_cloth';
  spineMaterial.side = THREE.DoubleSide;
  spineMaterial.userData.__woodConfigured = true;
  const leafMaterial = pageMaterial.clone();
  leafMaterial.name = 'ghibli_open_book_page';
  leafMaterial.vertexColors = true;
  leafMaterial.userData.__woodConfigured = true;
  const pasteMaterial = new THREE.MeshStandardMaterial({
    name: 'ghibli_board_paste',
    color: 0xe9dfc6,
    roughness: 0.97,
    metalness: 0,
    envMapIntensity: 0.06,
  });
  pasteMaterial.userData.__woodConfigured = true;
  // Text-block sides reuse the shelf books' striated page stock, rotated a
  // quarter turn so the page boundaries run parallel to the desk on the
  // fore-edge and the head/tail walls of the stack.
  let blockSideMaterial = pageMaterial;
  if (pageBlockMaterial) {
    blockSideMaterial = pageBlockMaterial.clone();
    if (pageBlockMaterial.map) {
      const sideMap = pageBlockMaterial.map.clone();
      sideMap.center.set(0.5, 0.5);
      sideMap.rotation = Math.PI / 2;
      sideMap.needsUpdate = true;
      blockSideMaterial.map = sideMap;
    }
  }

  // BoxGeometry group order is +x, -x, +y, -y, +z, -z.
  const boardFaces = (artUp) => (artUp
    ? [clothMaterial, clothMaterial, coverMaterial, pasteMaterial, clothMaterial, clothMaterial]
    : [clothMaterial, clothMaterial, pasteMaterial, coverMaterial, clothMaterial, clothMaterial]);
  const blockFaces = [
    blockSideMaterial, blockSideMaterial,
    leafMaterial, leafMaterial,
    blockSideMaterial, blockSideMaterial,
  ];

  // None of the rig casts: a moving board can project wall-sized rectangles
  // through the cabin's frozen sun frustum, and GTAO grounds the book on the
  // desk without those unstable long-range shadows.
  // The back half lies still: back board, and the lower half of the pages.
  const backBoard = new THREE.Mesh(new THREE.BufferGeometry(), boardFaces(false));
  const backBlock = new THREE.Mesh(new THREE.BufferGeometry(), blockFaces);
  // The front half turns over the gutter on `turn`, whose pivot sits at the
  // gutter, half way up the closed book: a half turn about it lays the front
  // board and the upper half of the pages flat beside the back half.
  const turn = new THREE.Group();
  const frontBoard = new THREE.Mesh(new THREE.BufferGeometry(), boardFaces(true));
  const frontBlock = new THREE.Mesh(new THREE.BufferGeometry(), blockFaces);
  turn.add(frontBoard, frontBlock);
  const spine = new THREE.Mesh(makeSpineGeometry(), spineMaterial);
  spine.frustumCulled = false;
  // Raised gilt bands of the volume (if it has any), bent along the spine.
  let gilt = [];
  for (const mesh of [backBoard, backBlock, frontBoard, frontBlock, spine]) mesh.receiveShadow = true;
  rig.add(backBoard, backBlock, turn, spine);

  let dims = null;
  const turnRemove = (mesh) => { mesh.parent?.remove(mesh); };
  const disposables = [];
  const keep = (geometry) => {
    disposables.push(geometry);
    return geometry;
  };

  // The closed book's measurements for one volume: thickness T, head-to-tail
  // height H and spine-to-fore-edge depth D (originalScale of the unit-cube
  // book). The gutter (rig x = 0) lies one spine-cloth thickness inside the
  // volume's spine edge.
  function measure(scale) {
    const thickness = scale.x;
    const boardT = THREE.MathUtils.clamp(thickness * 0.085, 0.012, 0.02);
    const plateT = boardT * 0.9;
    return { thickness, height: scale.y, depth: scale.z, boardT, plateT };
  }

  // Rebuild the boards, the two halves of the text block and the spine to THIS
  // volume's dimensions, and seat the rig so the closed stack overlays the
  // landed real mesh: spine on its spine edge, boards spanning the rest of the
  // depth, base on the desk.
  function setBook(entry, landingCenter) {
    disposables.splice(0).forEach((geometry) => geometry.dispose());
    const { thickness, height, depth, boardT, plateT } = measure(entry.originalScale);
    const boardW = depth - plateT;
    const half = (thickness - 2 * boardT) * 0.5;
    const blockW = boardW - 0.008;           // the boards overhang the pages
    const blockH = height - 0.02;            // at the fore-edge, head and tail
    const gap = 0.0005;
    dims = {
      thickness, height, boardT, boardW, half, gap,
      bulge: plateT,
      band: Math.min(plateT * 0.7, 0.012),
      dip: Math.min(half * 0.5, 0.045),
    };

    backBoard.geometry = keep(makeHingedBox(boardW, boardT, height));
    backBoard.position.set(0, boardT * 0.5, 0);
    backBlock.geometry = keep(makeBlock(blockW, half, blockH));
    backBlock.position.set(0, boardT + half * 0.5, 0);

    turn.position.set(-gap * 0.5, thickness * 0.5, 0);
    frontBlock.geometry = keep(makeBlock(blockW, half, blockH));
    frontBlock.position.set(gap * 0.5, half * 0.5, 0);
    frontBoard.geometry = keep(makeHingedBox(boardW, boardT, height));
    frontBoard.position.set(gap * 0.5, half + boardT * 0.5, 0);

    cropGeometryToAtlas(frontBoard.geometry, entry.book.index);
    cropGeometryToAtlas(backBoard.geometry, entry.book.index);
    const cloth = BOOK_CLOTH[entry.book.index % BOOK_CLOTH.length] || '#6b5d4a';
    clothMaterial.color.set(cloth);
    spineMaterial.color.set(cloth);
    // The board insides show only at the squares, where real cloth turns in.
    pasteMaterial.color.set(cloth).multiplyScalar(0.88);

    // The spine wears the volume's own painted art, and its gilt bands ride it.
    const art = spineArt(entry);
    dims.art = art.ok ? art : null;
    dims.scale = entry.originalScale;
    dims.centerY = entry.center.y;
    spine.material = art.ok && art.material ? art.material : spineMaterial;
    gilt.forEach(({ mesh }) => { turnRemove(mesh); });
    gilt = art.ok ? art.gilt.map((source) => {
      const geometry = keep(source.geometry.clone());
      geometry.getAttribute('position').setUsage(THREE.DynamicDrawUsage);
      const from = source.geometry.getAttribute('position');
      const params = new Float32Array(from.count * 3);
      for (let i = 0; i < from.count; i += 1) {
        const x = from.getX(i);
        params[i * 3] = clamp01(x + 0.5);
        params[i * 3 + 1] = Math.max(0, from.getZ(i) - art.surface(x)) * entry.originalScale.z;
        params[i * 3 + 2] = -(from.getY(i) - entry.center.y) * entry.originalScale.y;
      }
      const mesh = new THREE.Mesh(geometry, source.material);
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      rig.add(mesh);
      return { mesh, params };
    }) : [];
    rig.position.set(
      landingCenter.x,
      desk.surfaceY + 0.002,
      landingCenter.z + depth * 0.5 - plateT,
    );
    setOpenAmount(0);
  }

  const outer = [];
  const inner = [];
  const normals = [];
  for (let i = 0; i <= SPINE_SEGMENTS; i += 1) {
    outer.push(new THREE.Vector2());
    inner.push(new THREE.Vector2());
    normals.push(new THREE.Vector2());
  }
  const spineStart = new THREE.Vector2();
  const spineEnd = new THREE.Vector2();
  const spineControl = new THREE.Vector2();
  const chord = new THREE.Vector2();

  function updateSpine(angle) {
    const { thickness, gap, height } = dims;
    // From the back board's outer gutter corner to the front board's, which
    // turns with the front half about the pivot.
    spineStart.set(0, 0);
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const rx = gap * 0.5;
    const ry = thickness * 0.5;
    spineEnd.set(-gap * 0.5 + rx * c - ry * s, thickness * 0.5 + rx * s + ry * c);
    chord.subVectors(spineEnd, spineStart);
    const length = Math.max(chord.length(), 1e-6);
    // Outward is to the left of the chord, away from the pages.
    const bow = dims.bulge * (1 - ease(angle / Math.PI)) * 2;
    spineControl.set(
      (spineStart.x + spineEnd.x) * 0.5 - (chord.y / length) * bow,
      (spineStart.y + spineEnd.y) * 0.5 + (chord.x / length) * bow,
    );
    for (let i = 0; i <= SPINE_SEGMENTS; i += 1) {
      const t = i / SPINE_SEGMENTS;
      const a = (1 - t) * (1 - t);
      const b = 2 * (1 - t) * t;
      const d = t * t;
      outer[i].set(
        spineStart.x * a + spineControl.x * b + spineEnd.x * d,
        spineStart.y * a + spineControl.y * b + spineEnd.y * d,
      );
      // tangent, then its left-hand normal (outward)
      const tx = 2 * (1 - t) * (spineControl.x - spineStart.x) + 2 * t * (spineEnd.x - spineControl.x);
      const ty = 2 * (1 - t) * (spineControl.y - spineStart.y) + 2 * t * (spineEnd.y - spineControl.y);
      const tl = Math.hypot(tx, ty) || 1;
      normals[i].set(-ty / tl, tx / tl);
      inner[i].copy(outer[i]).addScaledVector(normals[i], -dims.band);
    }

    const geometry = spine.geometry;
    const pos = geometry.getAttribute('position');
    const nor = geometry.getAttribute('normal');
    const tex = geometry.getAttribute('uv');
    const zA = -height * 0.5 - 0.002;
    const zB = height * 0.5 + 0.002;
    // atlas coordinates: u across the thickness (back board to front), v along
    // the height (rig z runs from the head at -z to the tail at +z)
    const art = dims.art;
    const vOf = (z) => (art ? art.v(dims.centerY - z / dims.scale.y) : 0);
    const vA = vOf(zA);
    const vB = vOf(zB);
    let k = 0;
    let segment = 0;
    const put = (p, z, nx, ny, nz) => {
      pos.setXYZ(k, p.x, p.y, z);
      nor.setXYZ(k, nx, ny, nz);
      const t = (p === outer[segment + 1] || p === inner[segment + 1] ? segment + 1 : segment) / SPINE_SEGMENTS;
      tex.setXY(k, art ? art.u(t - 0.5) : 0, z === zA ? vA : vB);
      k += 1;
    };
    for (let i = 0; i < SPINE_SEGMENTS; i += 1) {
      segment = i;
      const o0 = outer[i]; const o1 = outer[i + 1];
      const i0 = inner[i]; const i1 = inner[i + 1];
      const n0 = normals[i]; const n1 = normals[i + 1];
      // outer face
      put(o0, zA, n0.x, n0.y, 0); put(o0, zB, n0.x, n0.y, 0); put(o1, zB, n1.x, n1.y, 0);
      put(o0, zA, n0.x, n0.y, 0); put(o1, zB, n1.x, n1.y, 0); put(o1, zA, n1.x, n1.y, 0);
      // inner face
      put(i0, zA, -n0.x, -n0.y, 0); put(i1, zB, -n1.x, -n1.y, 0); put(i0, zB, -n0.x, -n0.y, 0);
      put(i0, zA, -n0.x, -n0.y, 0); put(i1, zA, -n1.x, -n1.y, 0); put(i1, zB, -n1.x, -n1.y, 0);
      // head and tail ends of the band
      put(o0, zB, 0, 0, 1); put(i0, zB, 0, 0, 1); put(i1, zB, 0, 0, 1);
      put(o0, zB, 0, 0, 1); put(i1, zB, 0, 0, 1); put(o1, zB, 0, 0, 1);
      put(o0, zA, 0, 0, -1); put(i1, zA, 0, 0, -1); put(i0, zA, 0, 0, -1);
      put(o0, zA, 0, 0, -1); put(o1, zA, 0, 0, -1); put(i1, zA, 0, 0, -1);
    }
    pos.needsUpdate = true;
    nor.needsUpdate = true;
    tex.needsUpdate = true;

    // gilt: each vertex keeps its place across the spine (t), its height
    // above the spine's surface and its position along the height
    for (const { mesh, params } of gilt) {
      const g = mesh.geometry.getAttribute('position');
      for (let i = 0; i < g.count; i += 1) {
        const t = params[i * 3];
        const a = (1 - t) * (1 - t);
        const b = 2 * (1 - t) * t;
        const d = t * t;
        const px = spineStart.x * a + spineControl.x * b + spineEnd.x * d;
        const py = spineStart.y * a + spineControl.y * b + spineEnd.y * d;
        const tx = 2 * (1 - t) * (spineControl.x - spineStart.x) + 2 * t * (spineEnd.x - spineControl.x);
        const ty = 2 * (1 - t) * (spineControl.y - spineStart.y) + 2 * t * (spineEnd.y - spineControl.y);
        const tl = Math.hypot(tx, ty) || 1;
        const r = params[i * 3 + 1];
        g.setXYZ(i, px - (ty / tl) * r, py + (tx / tl) * r, params[i * 3 + 2]);
      }
      g.needsUpdate = true;
      mesh.geometry.computeVertexNormals();
    }
  }

  // One progress value drives both directions, so closing is the opening run
  // backward: the pages straighten, then the front half lifts and turns back.
  function setOpenAmount(amount) {
    if (!dims) return;
    const p = clamp01(amount);
    // Slow to lift, fastest as it passes upright, and set down softly.
    const angle = Math.PI * easeMore(p / 0.8);
    turn.rotation.z = angle;
    // Once the front half is nearly down, the pages relax into the gutter.
    const relax = ease((p - 0.64) / 0.36) * dims.dip;
    bendBlock(backBlock.geometry, 1, relax);
    bendBlock(frontBlock.geometry, -1, relax);
    updateSpine(angle);
  }

  // A camera that frames the open spread from the reader's side of the desk,
  // looking down at it: the closest distance at which every corner of the
  // spread (at the desk and at the page tops) falls inside the screen with a
  // margin, found by projecting them for this screen's aspect.
  const fitCamera = new THREE.PerspectiveCamera();
  function readingView(aspect, fovDeg) {
    if (!dims) return null;
    rig.updateMatrixWorld(true);
    const { boardW, gap, height, boardT, half } = dims;
    const top = boardT + half;
    const corners = [];
    for (const x of [-boardW - gap, boardW]) {
      for (const z of [-height * 0.5, height * 0.5]) {
        for (const y of [0, top]) corners.push(rig.localToWorld(new THREE.Vector3(x, y, z)));
      }
    }
    const head = rig.localToWorld(new THREE.Vector3(0, 0, -height * 0.5));
    const tail = rig.localToWorld(new THREE.Vector3(0, 0, height * 0.5));
    const center = rig.localToWorld(new THREE.Vector3(-gap * 0.5, top * 0.8, 0));
    const lift = THREE.MathUtils.degToRad(52);
    const direction = tail.sub(head).normalize().multiplyScalar(Math.cos(lift));
    direction.y = Math.sin(lift);
    fitCamera.fov = fovDeg;
    fitCamera.aspect = aspect;
    fitCamera.near = 0.01;
    fitCamera.far = 50;
    fitCamera.updateProjectionMatrix();
    const probe = new THREE.Vector3();
    const fits = (distance) => {
      fitCamera.position.copy(center).addScaledVector(direction, distance);
      fitCamera.lookAt(center);
      fitCamera.updateMatrixWorld(true);
      return corners.every((corner) => {
        probe.copy(corner).project(fitCamera);
        return Math.abs(probe.x) <= 0.86 && Math.abs(probe.y) <= 0.76;
      });
    };
    let near = 0.2;
    let far = 8;
    for (let i = 0; i < 28; i += 1) {
      const mid = (near + far) * 0.5;
      if (fits(mid)) far = mid; else near = mid;
    }
    const position = center.clone().addScaledVector(direction, far);
    return { position, center };
  }

  return {
    group: rig,
    setBook,
    setOpenAmount,
    readingView,
    landingCenter(entry, out) {
      const { thickness, depth, plateT } = measure(entry.originalScale);
      return out.set(READ_X, desk.surfaceY + thickness * 0.5, GUTTER_Z - depth * 0.5 + plateT);
    },
  };
}

function cubicPoint(out, a, b, c, d, t) {
  const u = 1 - t;
  const ka = u * u * u;
  const kb = 3 * u * u * t;
  const kc = 3 * u * t * t;
  const kd = t * t * t;
  return out.set(
    a.x * ka + b.x * kb + c.x * kc + d.x * kd,
    a.y * ka + b.y * kb + c.y * kc + d.y * kd,
    a.z * ka + b.z * kb + c.z * kc + d.z * kd,
  );
}

/**
 * Creates one pooled animation system for all 17 Blender-authored book meshes.
 * Shelf books remain the actual raycast targets (layer 0); no invisible proxy is
 * introduced, so the PROXY_LAYER post-processing contract stays untouched.
 */
export function createBookSystem({ root, interactives, desk, coverMaterial, manager }) {
  const entries = [];
  const byMesh = new WeakMap();
  let active = null;
  let hovered = null;
  let state = 'idle';
  let stateTime = 0;
  let openAmount = 0;
  let lastTime = null;
  let openResolve = null;
  let closeResolve = null;
  let openRig = null;
  let pageReady = false;
  let modelReady = false;

  let descendResolve = null;
  let returnTip = 0;

  // Each flight is a cubic curve through the CENTRE of the volume (so it turns
  // about its middle, not about a corner): out of the shelf along its spine
  // direction, then down onto the desk from straight above the landing spot.
  const pathStart = new THREE.Vector3();
  const pathOut = new THREE.Vector3();
  const pathIn = new THREE.Vector3();
  const pathEnd = new THREE.Vector3();
  const turnStart = new THREE.Quaternion();
  const turnEnd = new THREE.Quaternion();
  const landingCenter = new THREE.Vector3();
  const shelfCenter = new THREE.Vector3();
  const pathScratch = new THREE.Vector3();
  const offsetScratch = new THREE.Vector3();
  const outward = new THREE.Vector3();
  const matrixScratch = new THREE.Matrix4();
  const inverseScratch = new THREE.Matrix4();
  // Landed reading pose (iter 27, user feedback): the book lies flat with its
  // FRONT cover (local +x) up, its head (local +y) toward the wall, and its
  // SPINE (local +z) toward world +z — away from the window wall at z=-2.2 and
  // on the seated reader's left, so the cover swings open left-to-right like a
  // real book. The old basis pointed the spine at the camera (world +x).
  const flatBasis = new THREE.Matrix4().makeBasis(
    new THREE.Vector3(0, 1, 0),
    new THREE.Vector3(-1, 0, 0),
    new THREE.Vector3(0, 0, 1),
  );
  const flatQuaternion = new THREE.Quaternion().setFromRotationMatrix(flatBasis);

  window.__booksReady = false;
  window.__bookPagesReady = false;
  const pageTexture = loadRoomTexture(manager,
    'assets/textures/ghibli_book_pages.png',
    () => {
      pageReady = true;
      window.__bookPagesReady = true;
      if (modelReady) window.__booksReady = true;
    },
    (error) => {
      console.error('Failed to load the aged book-page texture', error);
      window.__bookTextureError = error;
    },
  );
  pageTexture.colorSpace = THREE.SRGBColorSpace;
  pageTexture.wrapS = pageTexture.wrapT = THREE.ClampToEdgeWrapping;
  pageTexture.minFilter = THREE.LinearMipmapLinearFilter;
  pageTexture.magFilter = THREE.LinearFilter;
  pageTexture.anisotropy = window.__caps.textureAnisotropy;

  const pageMaterial = new THREE.MeshStandardMaterial({
    name: 'ghibli_aged_book_page',
    map: pageTexture,
    color: 0xfff1c9,
    roughness: 0.98,
    metalness: 0,
    side: THREE.DoubleSide,
    envMapIntensity: 0.08,
  });
  pageMaterial.userData.__woodConfigured = true;
  // The rig's cover shares ONE material instance with the shelf meshes' front
  // boards (created in room.js): identical map, roughness, and env response,
  // so the flight->rig swap cannot pop shading or art.

  function rootLocalTransform(object, position, quaternion, scale) {
    root.updateMatrixWorld(true);
    object.updateMatrixWorld(true);
    inverseScratch.copy(root.matrixWorld).invert();
    matrixScratch.multiplyMatrices(inverseScratch, object.matrixWorld);
    matrixScratch.decompose(position, quaternion, scale);
  }

  function wrapBook(mesh, book) {
    const parent = mesh.parent;
    const originalPosition = mesh.position.clone();
    const originalQuaternion = mesh.quaternion.clone();
    const originalScale = mesh.scale.clone();
    mesh.geometry.computeBoundingBox();
    const bounds = mesh.geometry.boundingBox.clone();
    const center = bounds.getCenter(new THREE.Vector3());
    // Hinge on the visible lower spine edge. Using the hidden rear edge makes
    // the convex tail arc down through the shelf before the top can lean out.
    const pivotPoint = new THREE.Vector3(center.x, bounds.min.y, bounds.max.z);

    const anchor = new THREE.Group();
    anchor.name = `book_anchor_${book.index + 1}`;
    anchor.position.copy(originalPosition);
    anchor.quaternion.copy(originalQuaternion);
    anchor.scale.copy(originalScale);

    const tip = new THREE.Group();
    tip.name = `book_tip_${book.index + 1}`;
    tip.position.copy(pivotPoint);

    parent.remove(mesh);
    parent.add(anchor);
    anchor.add(tip);
    tip.add(mesh);
    mesh.position.copy(pivotPoint).multiplyScalar(-1);
    mesh.quaternion.identity();
    mesh.scale.set(1, 1, 1);

    mesh.userData.action = 'book';
    mesh.userData.book = book;

    const entry = {
      book,
      mesh,
      anchor,
      tip,
      parent,
      center,
      originalPosition,
      originalQuaternion,
      originalScale,
      shelfRootPosition: new THREE.Vector3(),
      shelfRootQuaternion: new THREE.Quaternion(),
      shelfRootScale: new THREE.Vector3(),
      tipAmount: 0,
      tipTarget: 0,
    };
    rootLocalTransform(anchor, entry.shelfRootPosition, entry.shelfRootQuaternion, entry.shelfRootScale);
    entries.push(entry);
    byMesh.set(mesh, entry);
    interactives.push(mesh);
    // The gilt bands and the recessed text block are child meshes plugging the
    // rim-ring openings, and the raycast is non-recursive — without their own
    // registration the hover/click would drop out exactly over the pages of a
    // tipped book.
    mesh.traverse((child) => {
      if (child === mesh || !child.isMesh) return;
      child.userData.action = 'book';
      child.userData.book = book;
      byMesh.set(child, entry);
      interactives.push(child);
    });
  }

  function bind(model, pageBlockMaterial = null) {
    const meshes = [];
    model.traverse((object) => {
      if (object.isMesh && Number.isInteger(object.userData.bookTextureIndex)) meshes.push(object);
    });
    meshes.sort((a, b) => a.userData.bookTextureIndex - b.userData.bookTextureIndex);
    if (meshes.length !== BOOK_LIBRARY.length) {
      console.warn(`Expected ${BOOK_LIBRARY.length} interactive books; found ${meshes.length}.`);
    }
    meshes.slice(0, BOOK_LIBRARY.length).forEach((mesh, index) => wrapBook(mesh, BOOK_LIBRARY[index]));
    if (meshes[0]) openRig = buildOpenRig(root, coverMaterial, pageMaterial, pageBlockMaterial, desk);
    modelReady = true;
    if (pageReady) window.__booksReady = true;
  }

  function setHovered(mesh) {
    const next = mesh ? byMesh.get(mesh) || null : null;
    if (hovered === next) return;
    if (hovered && hovered !== active) hovered.tipTarget = 0;
    hovered = next;
    if (hovered && hovered !== active && state === 'idle') hovered.tipTarget = 1;
  }

  // Centre of the active volume for an anchor pose (the anchor sits on the
  // volume's lower spine edge; its local frame is the unit-cube book).
  function centerOffset(quaternion) {
    return offsetScratch.copy(active.center).multiply(active.originalScale).applyQuaternion(quaternion);
  }

  function placeAnchor(center, quaternion) {
    active.anchor.quaternion.copy(quaternion);
    active.anchor.position.copy(center).sub(centerOffset(quaternion));
  }

  // Straight out of the shelf: the volume's spine faces the room, so its
  // local +z (levelled) is the way out.
  function shelfOutward(quaternion) {
    outward.set(0, 0, 1).applyQuaternion(quaternion);
    outward.y = 0;
    return outward.normalize();
  }

  function prepareFlight(entry) {
    entry.mesh.traverse((object) => {
      if (object.isMesh) object.castShadow = false;
    });
    root.attach(entry.anchor);
    entry.anchor.updateMatrixWorld(true);
    turnStart.copy(entry.anchor.quaternion);
    turnEnd.copy(flatQuaternion);
    pathStart.copy(entry.anchor.position).add(centerOffset(turnStart));
    pathOut.copy(pathStart).addScaledVector(shelfOutward(turnStart), PULL_OUT);
    pathOut.y += 0.04;
    openRig.landingCenter(entry, landingCenter);
    pathEnd.copy(landingCenter);
    pathIn.copy(pathEnd);
    pathIn.y += DESCENT;
  }

  function applyFlight(amount) {
    // Quick to leave the shelf, slow to settle on the desk.
    cubicPoint(pathScratch, pathStart, pathOut, pathIn, pathEnd, ease(amount ** 0.8));
    // The volume stays upright until it is clear of its neighbours, and lies
    // flat before its last drop. It keeps the hover's tilt while it is drawn
    // out, as a hand pulls a book by the top of its spine.
    const q = active.anchor.quaternion;
    q.slerpQuaternions(turnStart, turnEnd, easeMore((amount - 0.2) / 0.58));
    placeAnchor(pathScratch, q);
    active.tip.rotation.x = TIP_ANGLE * (1 - easeMore((amount - 0.1) / 0.5));
  }

  // Back to the shelf along the same kind of curve, from wherever the volume is.
  function startReturn() {
    returnTip = active.tip.rotation.x;
    turnStart.copy(active.anchor.quaternion);
    turnEnd.copy(active.shelfRootQuaternion);
    pathStart.copy(active.anchor.position).add(centerOffset(turnStart));
    pathOut.copy(pathStart);
    pathOut.y += DESCENT;
    shelfCenter.copy(active.shelfRootPosition).add(centerOffset(turnEnd));
    pathEnd.copy(shelfCenter);
    pathIn.copy(shelfCenter).addScaledVector(shelfOutward(turnEnd), PULL_OUT);
    pathIn.y += 0.04;
    state = 'returning';
    stateTime = 0;
  }

  function beginReturn() {
    if (!active) return;
    openRig.group.visible = false;
    active.anchor.visible = true;
    active.tip.rotation.x = 0;
    placeAnchor(landingCenter, flatQuaternion);
    active.anchor.scale.copy(active.originalScale);
    startReturn();
  }

  function applyReturn(amount) {
    cubicPoint(pathScratch, pathStart, pathOut, pathIn, pathEnd, ease(amount));
    const q = active.anchor.quaternion;
    q.slerpQuaternions(turnStart, turnEnd, easeMore((amount - 0.2) / 0.56));
    placeAnchor(pathScratch, q);
    active.tip.rotation.x = returnTip * (1 - ease(amount / 0.3));
  }

  function finishReturn() {
    const entry = active;
    entry.parent.attach(entry.anchor);
    entry.anchor.position.copy(entry.originalPosition);
    entry.anchor.quaternion.copy(entry.originalQuaternion);
    entry.anchor.scale.copy(entry.originalScale);
    entry.tip.rotation.x = 0;
    entry.tipAmount = 0;
    entry.tipTarget = 0;
    entry.mesh.visible = true;
    // Back in its static shelf pose the volume rejoins the cadence-refreshed
    // shadow maps; only the flight itself stays out of them (prepareFlight).
    entry.mesh.traverse((object) => {
      if (object.isMesh) object.castShadow = true;
    });
    active = null;
    state = 'idle';
    stateTime = 0;
    openAmount = 0;
    if (closeResolve) {
      const resolve = closeResolve;
      closeResolve = null;
      resolve();
    }
  }

  function settleDescent() {
    if (!descendResolve) return;
    const resolve = descendResolve;
    descendResolve = null;
    resolve();
  }

  function open(mesh) {
    const entry = byMesh.get(mesh);
    if (!entry || active || !openRig) return null;
    active = entry;
    hovered = null;
    entry.tipTarget = 1;
    state = 'flying';
    stateTime = 0;
    openAmount = 0;
    prepareFlight(entry);
    openRig.setBook(entry, landingCenter);
    openRig.group.visible = false;
    const finished = new Promise((resolve) => { openResolve = resolve; });
    const descending = new Promise((resolve) => { descendResolve = resolve; });
    return { book: entry.book, finished, descending };
  }

  function close() {
    if (!active) return Promise.resolve();
    settleDescent();
    if (openResolve) {
      const resolve = openResolve;
      openResolve = null;
      resolve({ cancelled: true, book: active.book });
    }
    const finished = new Promise((resolve) => { closeResolve = resolve; });
    if (state === 'flying') {
      startReturn();
    } else if (state === 'opening' || state === 'open') {
      state = 'closing';
      stateTime = 0;
    }
    return finished;
  }

  // (a shelf book tipping on hover, or the active book on its way: main.js refreshes the shadow maps more often then)
  let tipping = false;
  function update(time) {
    const dt = lastTime === null ? 0 : Math.min(0.05, Math.max(0, time - lastTime));
    lastTime = time;

    tipping = false;
    for (const entry of entries) {
      if (entry === active) continue;
      const damping = 1 - Math.exp(-dt * 13);
      entry.tipAmount += (entry.tipTarget - entry.tipAmount) * damping;
      // (an eased tip never arrives: the book's matrix went on changing in its last decimals for most of a minute,
      // and for as long nothing drawn from the room's shape could be kept. Within a hundred-thousandth it is there.)
      if (Math.abs(entry.tipTarget - entry.tipAmount) < 1e-5) entry.tipAmount = entry.tipTarget;
      entry.tip.rotation.x = entry.tipAmount * TIP_ANGLE;
      if (entry.tipTarget !== entry.tipAmount) tipping = true;
    }

    if (!active || dt <= 0) return;
    stateTime += dt;
    if (state === 'flying') {
      const p = clamp01(stateTime / FLIGHT_SECONDS);
      applyFlight(p);
      if (p >= CAMERA_CUE) settleDescent();
      if (p >= 1) {
        active.anchor.visible = false;
        openRig.group.visible = true;
        state = 'opening';
        // Hand the flight's frame overshoot to the opening, so the rig's first
        // frame already continues the motion.
        stateTime = Math.max(0, stateTime - FLIGHT_SECONDS);
        openAmount = clamp01(stateTime / OPEN_SECONDS);
        openRig.setOpenAmount(openAmount);
      }
    } else if (state === 'opening') {
      openAmount = clamp01(stateTime / OPEN_SECONDS);
      openRig.setOpenAmount(openAmount);
      if (openAmount >= 1) {
        state = 'open';
        if (openResolve) {
          const resolve = openResolve;
          openResolve = null;
          resolve({ cancelled: false, book: active.book });
        }
      }
    } else if (state === 'closing') {
      openAmount = clamp01(openAmount - dt / CLOSE_SECONDS);
      openRig.setOpenAmount(openAmount);
      if (openAmount <= 0) beginReturn();
    } else if (state === 'returning') {
      const p = clamp01(stateTime / RETURN_SECONDS);
      applyReturn(p);
      if (p >= 1) finishReturn();
    }
  }

  function getReadingView(aspect, fovDeg) {
    return openRig ? openRig.readingView(aspect, fovDeg) : null;
  }

  const api = {
    bind,
    setHovered,
    open,
    close,
    update,
    getReadingView,
    get activeBook() { return active ? active.book : null; },
    get state() { return state; },
    get moving() { return tipping || (active != null && state !== 'idle' && state !== 'open'); },
    get openAmount() { return openAmount; },
    get entries() { return entries; },
  };
  window.__bookSystem = api;
  return api;
}
