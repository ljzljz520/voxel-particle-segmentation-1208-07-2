/**
 * Specimen tray UI: point-and-select, native per-grain volume, and the
 * face-by-face audit export.
 */
import './style.css';
import { Color, Vector2, Vector3 } from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { pickGrain } from './pick.ts';
import {
  buildScene,
  disposeState,
  specimenBounds,
  type GrainRenderable,
  type RendererState,
} from './render.ts';
import { grainPalette } from '../core/palette.ts';
import { buildSample, sampleCatalog, type SampleDescriptor, type BuiltSample } from '../core/samples.ts';
import { decodeSpecimen } from '../core/specimen.ts';
import { faceAudit } from '../core/connectivity.ts';
import type { Connectivity } from '../core/connectivity.ts';

const canvas = document.getElementById('stage') as HTMLCanvasElement;
const sceneHost = canvas.parentElement as HTMLElement;

const palette = grainPalette();
const catalog = sampleCatalog();

type WebGLRenderer = import('three').WebGLRenderer;
let renderer: WebGLRenderer | null = null;
let controls: OrbitControls | null = null;
let state: RendererState | null = null;
let currentConnectivity: Connectivity = 6;
let selected: GrainRenderable | null = null;
let hovered: GrainRenderable | null = null;
let busy = false;

interface ActiveSpecimen {
  dims: [number, number, number];
  /** Current-frame occupancy. */
  voxels: Uint8Array;
  /** Frame the box was loaded in, before any reverse/rotate action. */
  frameVoxels: Uint8Array;
  labels: Uint32Array;
  counts: Uint32Array;
  minIndex: Uint32Array;
  objectCount: number;
  name: string;
}
let active: ActiveSpecimen | null = null;

void init();

async function init(): Promise<void> {
  renderer = new (await import('three')).WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setClearColor(0x0f1216, 1);
  resize();

  window.addEventListener('resize', resize);
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerleave', () => onPointerMove(null));
  canvas.addEventListener('pointerdown', onPointerDown);

  populateCatalog();
  bindToolbar();
  setStatus('载入整箱样本 …');
  await loadBattery();
  requestAnimationFrame(tick);
}

function resize(): void {
  if (!renderer) return;
  const w = Math.max(1, sceneHost.clientWidth);
  const h = Math.max(1, sceneHost.clientHeight);
  renderer.setSize(w, h, false);
  if (state) {
    state.camera.aspect = w / h;
    state.camera.updateProjectionMatrix();
  }
}

function tick(): void {
  requestAnimationFrame(tick);
  controls?.update();
  if (renderer && state) renderer.render(state.scene, state.camera);
}

function applyCamera(centre: Vector3, radius: number): void {
  if (!state || !controls) return;
  const cam = state.camera;
  const dir = new Vector3(0.8, 0.85, 0.9).normalize();
  cam.position.copy(centre).add(dir.multiplyScalar(radius * 2.3));
  cam.near = Math.max(0.05, radius * 0.001);
  cam.far = radius * 40;
  cam.updateProjectionMatrix();
  controls.target.copy(centre);
  controls.minDistance = radius * 0.3;
  controls.maxDistance = radius * 7;
  controls.update();
}

/* ------------------------------------------------------------------ display */

async function installLabeled(
  dims: [number, number, number],
  voxels: Uint8Array,
  labels: Uint32Array,
  counts: Uint32Array,
  minIndex: Uint32Array,
  objectCount: number,
  name: string,
  frameVoxels: Uint8Array,
): Promise<void> {
  const next = buildScene(dims, voxels, labels, counts, minIndex, objectCount, palette);
  if (state) disposeState(state);
  const camera = next.camera;
  if (controls) controls.dispose();
  state = next;
  controls = new OrbitControls(camera, canvas);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.rotateSpeed = 0.75;
  camera.aspect = Math.max(1, sceneHost.clientWidth) / Math.max(1, sceneHost.clientHeight);
  applyCamera(specimenBounds(dims, labels).centre, specimenBounds(dims, labels).radius);

  active = {
    dims, voxels, frameVoxels, labels, counts, minIndex, objectCount, name,
  };
  selected = null;
  hovered = null;
  refreshSelectionPanel();
  refreshGrainList();
  const filled = totalCells(counts);
  const kmax = dims.join('×');
  setStatus(`${name} · 连通 ${currentConnectivity} · ${objectCount} 粒可选 · ${filled.toLocaleString()} 格 · 外框 ${kmax}`);
}

/* ------------------------------------------------------------------ input */

function onPointerMove(ev: PointerEvent | null): void {
  if (busy) return;
  const hit = ev ? pickAt(ev) : null;
  if (hit !== hovered) {
    if (hovered) setEmissive(hovered, null);
    hovered = hit;
    if (hovered) setEmissive(hovered, 0x3b3322);
    canvas.style.cursor = hovered ? 'pointer' : 'grab';
    highlightGrainRow(hovered?.id ?? null);
  }
}

function onPointerDown(ev: PointerEvent): void {
  if (busy || ev.button !== 0) return;
  select(pickAt(ev));
}

function pickAt(ev: PointerEvent): GrainRenderable | null {
  if (!state) return null;
  const rect = canvas.getBoundingClientRect();
  const ndc = new Vector2(
    ((ev.clientX - rect.left) / rect.width) * 2 - 1,
    -((ev.clientY - rect.top) / rect.height) * 2 + 1,
  );
  const hit = pickGrain(
    state.grains.map((g) => ({ id: g.id, mesh: g.mesh })),
    state.camera,
    ndc,
  );
  return hit ? state.byId.get(hit.id) ?? null : null;
}

function setEmissive(grain: GrainRenderable, hex: number | null): void {
  const mat = grain.mesh.material as import('three').MeshStandardMaterial;
  if (!mat) return;
  mat.emissive = hex === null ? new Color(0x000000) : new Color(hex);
  mat.emissiveIntensity = hex === null ? 0 : 0.28;
}

function select(grain: GrainRenderable | null): void {
  if (selected) setEmissive(selected, null);
  selected = grain;
  if (selected) setEmissive(selected, 0xffcf3f);
  refreshSelectionPanel();
  highlightGrainRow(selected?.id ?? null);
}

/* ------------------------------------------------------------------ panels */

interface ManifestEntry {
  file: string;
  name: string;
  /** Number of grains planted into the box, before face merging. */
  planted: number;
  dims: [number, number, number];
  filled: number;
  /** Native selectable object count under 6-connectivity. */
  objects: number;
  volumes: number[];
}
let manifest: { count: number; samples: ManifestEntry[] } | null = null;

function populateCatalog(): void {
  const sel = document.getElementById('sample-select') as HTMLSelectElement;
  const battery = document.createElement('option');
  battery.value = 'battery';
  battery.textContent = '整箱 · 256³（内建）';
  battery.selected = true;
  sel.appendChild(battery);

  void fetch('/samples/manifest.json')
    .then((r) => {
      if (!r.ok) throw new Error('无样本清单');
      return r.json() as Promise<{ count: number; samples: ManifestEntry[] }>;
    })
    .then((m) => {
      manifest = m;
      m.samples.forEach((entry, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = `${entry.name} → ${entry.objects} 粒可选`;
        sel.appendChild(opt);
      });
    })
    .catch(() => {
      // Fall back to the deterministic in-memory catalogue.
      catalog.forEach((desc, idx) => {
        const opt = document.createElement('option');
        opt.value = String(idx);
        opt.textContent = desc.name;
        sel.appendChild(opt);
      });
    });

  sel.addEventListener('change', () => {
    if (busy) return;
    if (sel.value === 'battery') {
      void loadBattery();
    } else if (manifest) {
      void loadSampleFile(manifest.samples[Number(sel.value)]);
    } else {
      void loadGenerated(catalog[Number(sel.value)]);
    }
  });
}

async function loadSampleFile(entry: ManifestEntry): Promise<void> {
  setBusy(true);
  setStatus(`载入 ${entry.name} …`);
  try {
    const text = await fetch(`/samples/${entry.file}`).then((r) => r.text());
    const decoded = decodeSpecimen(text);
    await labelAndInstall(decoded.dims, decoded.voxels, decoded.voxels, entry.name);
  } catch (err) {
    setStatus(`载入失败：${(err as Error).message}`);
  } finally {
    setBusy(false);
  }
}

function bindToolbar(): void {
  const conn = document.getElementById('conn-select') as HTMLSelectElement;
  conn.value = String(currentConnectivity);
  conn.addEventListener('change', () => {
    currentConnectivity = Number(conn.value) as Connectivity;
    void relabelCurrent();
  });

  const fileInput = document.getElementById('file-input') as HTMLInputElement;
  (document.getElementById('import-btn') as HTMLButtonElement).addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    if (file) void importFile(file);
  });

  (document.getElementById('reverse-btn') as HTMLButtonElement).addEventListener('click', () => void applyTransform('reverse'));
  (document.getElementById('rotate-btn') as HTMLButtonElement).addEventListener('click', () => void applyTransform('rotate'));
  (document.getElementById('audit-btn') as HTMLButtonElement).addEventListener('click', () => exportAudit());
}

function refreshSelectionPanel(): void {
  const panel = document.getElementById('selection') as HTMLElement;
  if (!selected || !active) {
    panel.innerHTML = '<p class="muted">点选一粒查看编号与实占格数。</p>';
    return;
  }
  const g = selected;
  const [nx, ny] = active.dims;
  const flat = g.minIndex;
  const x = flat % nx;
  const y = Math.floor(flat / nx) % ny;
  const z = Math.floor(flat / (nx * ny));
  panel.innerHTML =
    `<div class="sel-title">颗粒 #${g.id}</div>` +
    `<div class="sel-row"><span>实占格数</span><strong>${g.cells.toLocaleString()}</strong></div>` +
    `<div class="sel-row"><span>体积</span><strong>${g.cells.toLocaleString()} 格³</strong></div>` +
    `<div class="sel-row"><span>最小原格号</span><strong>${flat.toLocaleString()}</strong></div>` +
    `<div class="sel-row"><span>原点格</span><strong>(${x}, ${y}, ${z})</strong></div>` +
    `<div class="sel-row"><span>框内编号</span><strong>#${g.id} / ${active.objectCount}</strong></div>`;
}

function refreshGrainList(): void {
  const list = document.getElementById('grain-list') as HTMLElement;
  list.textContent = '';
  const countEl = document.getElementById('grain-count') as HTMLElement;
  if (!state) {
    countEl.textContent = '0';
    return;
  }
  const grains = state.grains.slice().sort((a, b) => a.minIndex - b.minIndex);
  countEl.textContent = String(grains.length);
  const frag = document.createDocumentFragment();
  for (const grain of grains) {
    const row = document.createElement('div');
    row.className = 'grain-row';
    row.dataset.id = String(grain.id);
    const swatch = document.createElement('span');
    swatch.className = 'swatch';
    swatch.style.background = `#${(grain.mesh.userData.baseColour as Color).getHexString()}`;
    const name = document.createElement('span');
    name.className = 'grain-name';
    name.textContent = `#${grain.id}`;
    const vol = document.createElement('span');
    vol.className = 'grain-vol';
    vol.textContent = `${grain.cells.toLocaleString()} 格`;
    row.append(swatch, name, vol);
    row.addEventListener('mouseenter', () => { if (!busy) highlightGrainRow(grain.id, true); });
    row.addEventListener('mouseleave', () => highlightGrainRow(null));
    row.addEventListener('click', () => select(grain));
    frag.appendChild(row);
  }
  list.appendChild(frag);
}

function highlightGrainRow(id: number | null, localHover = false): void {
  const rows = document.querySelectorAll<HTMLElement>('.grain-row');
  rows.forEach((row) => {
    const thisId = Number(row.dataset.id);
    row.classList.toggle('active', thisId === (selected?.id ?? -1));
    row.classList.toggle('hover', thisId === id);
    if (!localHover && thisId !== id && hovered && thisId === hovered.id) {
      // keep pointer hover in sync with the list
    }
  });
}

function setStatus(text: string): void {
  (document.getElementById('status') as HTMLElement).textContent = text;
}

function setBusy(v: boolean): void {
  busy = v;
  if (v) canvas.style.cursor = 'progress';
}

/* ------------------------------------------------------------------ flows */

async function loadGenerated(desc: SampleDescriptor): Promise<void> {
  setBusy(true);
  setStatus(`生成样本 ${desc.name} …`);
  await delay(20);
  const built: BuiltSample = buildSample(desc);
  await labelAndInstall(built.dims, built.voxels, built.voxels, desc.name);
  setBusy(false);
}

async function loadBattery(): Promise<void> {
  setBusy(true);
  setStatus('装配整箱：180 种植粒、256³ 外框 …');
  await delay(20);
  const built = buildSample({
    id: 'battery',
    name: '整箱 · 256³',
    grains: 180,
    dims: [256, 256, 256],
    seed: 424242,
    minCells: 1500,
    maxCells: 4200,
    pairFraction: 0.34,
  });
  await labelAndInstall(built.dims, built.voxels, built.voxels, '整箱 · 256³');
  setBusy(false);
}

async function relabelCurrent(): Promise<void> {
  if (!active || busy) return;
  setStatus(`按 ${currentConnectivity} 邻域重新标号 …`);
  await labelAndInstall(active.dims, active.voxels, active.frameVoxels, active.name);
}

/** Send a copy of the box to the worker and display the returned labels. */
async function labelAndInstall(
  dims: [number, number, number],
  voxels: Uint8Array,
  frameVoxels: Uint8Array,
  name: string,
): Promise<void> {
  setBusy(true);
  setStatus(`标号中（${currentConnectivity} 邻域）…`);
  const worker = new Worker(new URL('../worker/label.worker.ts', import.meta.url), { type: 'module' });
  const requestId = Math.random();
  const result = await new Promise<{
    objectCount: number;
    labels: Uint32Array;
    counts: Uint32Array;
    minIndex: Uint32Array;
    elapsedMs: number;
  }>((resolve, reject) => {
    worker.onmessage = (ev) => {
      if (ev.data?.type === 'labeled' && ev.data.id === requestId) resolve(ev.data);
    };
    worker.onerror = (e) => reject(new Error(e.message || 'worker failed'));
    // Copy the buffer so both the caller's box and the worker hold their own.
    const copy = voxels.slice();
    worker.postMessage(
      { type: 'label', id: requestId, dims, voxels: copy, connectivity: currentConnectivity },
      [copy.buffer],
    );
  }).finally(() => worker.terminate());

  await installLabeled(dims, voxels, result.labels, result.counts, result.minIndex, result.objectCount, name, frameVoxels);
  const filled = totalCells(result.counts);
  setStatus(
    `${name} · 连通 ${currentConnectivity} · ${result.objectCount} 粒可选 · ` +
      `${filled.toLocaleString()} 格 · 标号 ${result.elapsedMs.toFixed(0)} ms`,
  );
  setBusy(false);
}

async function applyTransform(kind: 'reverse' | 'rotate'): Promise<void> {
  if (!active || busy) return;
  setBusy(true);
  setStatus(kind === 'reverse' ? '倒序重排 …' : '整箱旋转 90° …');
  const { transformVoxels } = await import('../core/transform.ts');
  const t = kind === 'reverse'
    ? { quarterTurns: 0 as const, axis: 'z' as const, reverseZ: true }
    : { quarterTurns: 1 as const, axis: 'z' as const, reverseZ: false };
  const beforeVolumes = Array.from(active.counts).slice(1).sort((a, b) => a - b) as number[];
  const transformed = transformVoxels(active.dims, active.voxels, t);
  await labelAndInstall(transformed.dims, transformed.voxels, active.frameVoxels, active.name);

  const afterVolumes = (state!.grains.map((g) => g.cells) as number[]).sort((a, b) => a - b);
  setStatus(
    `${kind === 'reverse' ? '倒序' : '旋转 90°'}后 · ${afterVolumes.length} 粒 · ` +
      `体积${sameSeries(beforeVolumes, afterVolumes) ? '不变' : '有差异'}`,
  );
  setBusy(false);
}

function sameSeries(a: number[], b: number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

async function importFile(file: File): Promise<void> {
  setBusy(true);
  setStatus(`导入 ${file.name} …`);
  try {
    const text = await file.text();
    const decoded = decodeSpecimen(text);
    await labelAndInstall(decoded.dims, decoded.voxels, decoded.voxels, decoded.name || file.name);
  } catch (err) {
    setStatus(`导入失败：${(err as Error).message}`);
  } finally {
    setBusy(false);
  }
}

/* ------------------------------------------------------------------ audit */

function exportAudit(): void {
  if (!active || !state) {
    setStatus('先生成一个样本，再导出核对清单。');
    return;
  }
  const { dims, voxels, labels, counts, minIndex } = active;
  const lines: string[] = [];
  lines.push('# 按面逐格核对的小样清单');
  lines.push(`# 外框 ${dims.join('×')}  ·  连通 ${currentConnectivity}  ·  ${active.objectCount} 粒可选`);
  lines.push('# 每行：原格号  坐标  颗粒编号  暴露面(位0..5 = +x,+y,+z,-x,-y,-z)  该粒体积');
  const audit = faceAudit({ dims, connectivity: currentConnectivity, objectCount: active.objectCount, labels, counts, minIndex, elapsedMs: 0 }, voxels);
  for (const row of audit) {
    lines.push(
      `${row.index}\t(${row.x},${row.y},${row.z})\t#${row.objectId}\t${row.exposed.toString(16).padStart(6, '0')}\t${counts[row.objectId]}`,
    );
  }
  const blob = new Blob([lines.join('\n')], { type: 'text/tab-separated-values' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${active.name.replace(/\W+/g, '-')}-audit.tsv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  setStatus(`已导出核对清单：${audit.length.toLocaleString()} 格`);
}

/* ------------------------------------------------------------------ util */

function totalCells(counts: Uint32Array): number {
  let n = 0;
  for (let i = 1; i < counts.length; i++) n += counts[i];
  return n;
}

function delay(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
