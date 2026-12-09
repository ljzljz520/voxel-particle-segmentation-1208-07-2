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
import { materialName, densityForLabel } from '../core/materials.ts';
import { type BaggingResult, type BagRecord } from '../core/bagging.ts';
import {
  initWeighing,
  weighBag,
  issueBag,
  withdrawBag,
  reweighBag,
  canSignOff,
  buildBagSheet,
  withinScaleTolerance,
  type WeighState,
  type WeighedBag,
} from '../core/weighing.ts';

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
  /** Original material label per cell in the current frame; 0 = empty. */
  materialLabels: Uint16Array;
  /** Broken-particle reject flags per cell. */
  rejects: Uint8Array;
  /** Raw per-cell volume in the current frame. */
  cellVolumes: Float32Array;
}
let active: ActiveSpecimen | null = null;
let bagging: BaggingResult | null = null;
let weighState: WeighState | null = null;
let baggingToken = 0;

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

interface RasterBundle {
  materialLabels: Uint16Array;
  rejects: Uint8Array;
  cellVolumes: Float32Array;
}

async function installLabeled(
  dims: [number, number, number],
  voxels: Uint8Array,
  labels: Uint32Array,
  counts: Uint32Array,
  minIndex: Uint32Array,
  objectCount: number,
  name: string,
  frameVoxels: Uint8Array,
  rasters: RasterBundle,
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
    materialLabels: rasters.materialLabels,
    rejects: rasters.rejects,
    cellVolumes: rasters.cellVolumes,
  };
  selected = null;
  hovered = null;
  refreshSelectionPanel();
  refreshGrainList();
  runBagging();
  const filled = totalCells(counts);
  const kmax = dims.join('×');
  setStatus(`${name} · 连通 ${currentConnectivity} · ${objectCount} 粒可选 · ${filled.toLocaleString()} 格 · 外框 ${kmax}`);
}

/** Split the active tray into material bags and reset the weighing workflow. */
function runBagging(): void {
  if (!active) return;
  const token = ++baggingToken;
  bagging = null;
  weighState = null;
  refreshBagPanel();
  const { dims, materialLabels, rejects, cellVolumes } = active;
  const worker = new Worker(new URL('../worker/bagging.worker.ts', import.meta.url), { type: 'module' });
  const requestId = Math.random();
  // Transfer copies so the active specimen keeps ownership of its rasters.
  const labelCopy = materialLabels.slice();
  const rejectCopy = rejects.slice();
  const volumeCopy = cellVolumes.slice();
  worker.onmessage = (ev: MessageEvent) => {
    if (ev.data?.type !== 'bagged' || ev.data.id !== requestId) return;
    worker.terminate();
    // A newer tray was installed while this worker was running.
    if (token !== baggingToken) return;
    bagging = ev.data.result as BaggingResult;
    weighState = initWeighing(bagging);
    refreshBagPanel();
  };
  worker.onerror = (e) => {
    worker.terminate();
    if (token === baggingToken) setStatus(`分袋计量失败：${e.message}`);
  };
  worker.postMessage(
    { type: 'bag', id: requestId, dims, labels: labelCopy, rejects: rejectCopy, volumes: volumeCopy },
    [labelCopy.buffer, rejectCopy.buffer, volumeCopy.buffer],
  );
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
    await labelAndInstall(decoded.dims, decoded.voxels, decoded.voxels, entry.name, (objectLabels) =>
      rastersFromDecoded(decoded, objectLabels));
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
  (document.getElementById('weigh-all-btn') as HTMLButtonElement).addEventListener('click', () => weighAllBags());
  (document.getElementById('issue-all-btn') as HTMLButtonElement).addEventListener('click', () => issueAllBags());
  (document.getElementById('bag-sheet-btn') as HTMLButtonElement).addEventListener('click', () => exportBagSheet());
}

/* ------------------------------------------------------------------ bagging */

function refreshBagPanel(): void {
  const list = document.getElementById('bag-list') as HTMLElement;
  const countEl = document.getElementById('bag-count') as HTMLElement;
  const summary = document.getElementById('bag-summary') as HTMLElement;
  list.textContent = '';
  if (!bagging || !weighState || !active) {
    countEl.textContent = '0';
    summary.textContent = '按原始物料标签逐袋分装，破颗粒进废料袋。';
    return;
  }
  countEl.textContent = String(bagging.bags.length);
  const issued = weighState.bags.filter((b) => b.status === 'issued').length;
  const ok = canSignOff(weighState);
  summary.innerHTML =
    `正常袋 <strong>${bagging.bags.length}</strong> · 废料 ${bagging.wasteCells.toLocaleString()} 格` +
    ` · 原盘净重 <strong>${bagging.trayNetWeight.toFixed(3)} g</strong>` +
    ` · 容差 ±${weighState.trayTolerance.toFixed(3)} g` +
    ` · 已签发 ${issued}/${bagging.bags.length}` +
    (ok ? ' · <span class="tag tag-ok">可签发</span>' : '');

  const frag = document.createDocumentFragment();
  for (const bag of weighState.bags) {
    frag.appendChild(renderBagRow(bag));
  }
  if (bagging.wasteBags.length) {
    const wasteHead = document.createElement('div');
    wasteHead.className = 'bag-waste-head';
    wasteHead.textContent = `废料袋 · ${bagging.wasteBags.length} 类标签 · ${bagging.wasteTotal.netWeight.toFixed(3)} g（不计入净重）`;
    frag.appendChild(wasteHead);
    for (const wb of bagging.wasteBags) {
      frag.appendChild(renderWasteRow(wb));
    }
  }
  list.appendChild(frag);
}

function renderBagRow(bag: WeighedBag): HTMLElement {
  const r = bag.record;
  const row = document.createElement('div');
  row.className = `bag-row status-${bag.status}`;
  const diff = bag.observed === null ? null : bag.observed - r.netWeight;
  const inTol = withinScaleTolerance(bag);
  row.innerHTML =
    `<div class="bag-line">` +
    `<span class="bag-no">#${r.bagNo}</span>` +
    `<span class="bag-label">${materialName(r.label)}</span>` +
    `<span class="bag-status">${statusLabel(bag.status)}</span>` +
    `</div>` +
    `<div class="bag-meta">密度 ${densityForLabel(r.label).toFixed(3)} · 原始体积 ${r.rawVolume.toFixed(2)} · 计算 ${r.netWeight.toFixed(3)} g</div>` +
    `<div class="bag-meta">实称 ${bag.observed === null ? '—' : bag.observed.toFixed(3) + ' g'} ` +
    (diff === null ? '' : `· 差值 <span class="${inTol ? 'ok' : 'bad'}">${diff >= 0 ? '+' : ''}${diff.toFixed(3)} g</span>`) +
    `</div>`;

  const actions = document.createElement('div');
  actions.className = 'bag-row-actions';
  const weighBtn = document.createElement('button');
  weighBtn.type = 'button';
  weighBtn.textContent = bag.status === 'withdrawn' ? '重装上秤' : '上秤';
  weighBtn.addEventListener('click', () => {
    if (!weighState) return;
    // Simulated scale: a small deterministic reading near the computed weight.
    const jitter = ((r.bagNo * 13) % 9 - 4) * 0.02;
    const reading = +(r.netWeight + jitter).toFixed(3);
    if (bag.status === 'withdrawn') reweighBag(weighState, r.bagNo, reading);
    else weighBag(weighState, r.bagNo, reading);
    refreshBagPanel();
  });
  const issueBtn = document.createElement('button');
  issueBtn.type = 'button';
  issueBtn.textContent = '签发';
  issueBtn.disabled = !inTol || bag.status === 'issued';
  issueBtn.addEventListener('click', () => {
    if (!weighState) return;
    issueBag(weighState, r.bagNo);
    refreshBagPanel();
  });
  const withdrawBtn = document.createElement('button');
  withdrawBtn.type = 'button';
  withdrawBtn.textContent = '撤回重装';
  withdrawBtn.disabled = bag.status !== 'issued';
  withdrawBtn.addEventListener('click', () => {
    if (!weighState) return;
    withdrawBag(weighState, r.bagNo);
    refreshBagPanel();
  });
  actions.append(weighBtn, issueBtn, withdrawBtn);
  row.appendChild(actions);
  return row;
}

function renderWasteRow(r: BagRecord): HTMLElement {
  const row = document.createElement('div');
  row.className = 'bag-row bag-waste';
  row.innerHTML =
    `<div class="bag-line"><span class="bag-no">废料</span>` +
    `<span class="bag-label">${materialName(r.label)}</span><span class="bag-status">剔除</span></div>` +
    `<div class="bag-meta">${r.cells} 格 · 原始体积 ${r.rawVolume.toFixed(2)} · ${r.netWeight.toFixed(3)} g</div>`;
  return row;
}

function statusLabel(status: WeighedBag['status']): string {
  switch (status) {
    case 'pending': return '待称';
    case 'weighed': return '已称';
    case 'issued': return '已签发';
    case 'withdrawn': return '撤回重装';
  }
}

function weighAllBags(): void {
  if (!weighState || !bagging) return;
  for (const bag of weighState.bags) {
    if (bag.status === 'issued') continue;
    const jitter = ((bag.record.bagNo * 13) % 9 - 4) * 0.02;
    const reading = +(bag.record.netWeight + jitter).toFixed(3);
    if (bag.status === 'withdrawn') reweighBag(weighState, bag.record.bagNo, reading);
    else weighBag(weighState, bag.record.bagNo, reading);
  }
  refreshBagPanel();
  setStatus('已按计算净重模拟整盘上秤，逐袋核对差值。');
}

function issueAllBags(): void {
  if (!weighState) return;
  for (const bag of weighState.bags) {
    if (bag.status === 'issued') continue;
    if (!withinScaleTolerance(bag)) {
      setStatus(`袋 #${bag.record.bagNo} 称重超差，整盘暂不能签发。`);
      refreshBagPanel();
      return;
    }
    issueBag(weighState, bag.record.bagNo);
  }
  refreshBagPanel();
  setStatus(canSignOff(weighState) ? '整盘袋单已签发，总净重落在原盘容差内。' : '已逐袋签发，但总净重超出原盘容差。');
}

function exportBagSheet(): void {
  if (!bagging || !weighState || !active) {
    setStatus('先载入试样盘，再导出称重袋单。');
    return;
  }
  const tsv = buildBagSheet(bagging, weighState, active.name);
  const blob = new Blob([tsv], { type: 'text/tab-separated-values' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${active.name.replace(/\W+/g, '-')}-bag-sheet.tsv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  setStatus(`已导出称重袋单：${bagging.bags.length} 袋`);
}

interface GrainMaterialSlice {
  label: number;
  cells: number;
  rawVolume: number;
  netWeight: number;
  rejectCells: number;
}

/** Aggregate the material labels carried inside one selectable object. */
function summarizeGrain(objectId: number): GrainMaterialSlice[] {
  if (!active) return [];
  const { labels, materialLabels, rejects, cellVolumes } = active;
  const byLabel = new Map<number, GrainMaterialSlice>();
  for (let i = 0; i < labels.length; i++) {
    if (labels[i] !== objectId) continue;
    const mat = materialLabels[i];
    const v = cellVolumes[i] || 1;
    let slice = byLabel.get(mat);
    if (!slice) {
      slice = { label: mat, cells: 0, rawVolume: 0, netWeight: 0, rejectCells: 0 };
      byLabel.set(mat, slice);
    }
    slice.cells++;
    slice.rawVolume += v;
    slice.netWeight += v * densityForLabel(mat);
    if (rejects[i] !== 0) slice.rejectCells++;
  }
  return [...byLabel.values()].sort((a, b) => a.label - b.label);
}

function refreshSelectionPanel(): void {
  const panel = document.getElementById('selection') as HTMLElement;
  if (!selected || !active) {
    panel.innerHTML = '<p class="muted">点选一粒查看编号、物料标签、密度与原始体积。</p>';
    return;
  }
  const g = selected;
  const [nx, ny] = active.dims;
  const flat = g.minIndex;
  const x = flat % nx;
  const y = Math.floor(flat / nx) % ny;
  const z = Math.floor(flat / (nx * ny));
  const slices = summarizeGrain(g.id);
  const rejectCells = slices.reduce((n, s) => n + s.rejectCells, 0);
  const rows = slices
    .map((s) => {
      const density = densityForLabel(s.label);
      return (
        `<div class="mat-slice ${s.rejectCells ? 'is-reject' : ''}">` +
        `<div class="mat-head"><strong>${materialName(s.label)}</strong>` +
        (s.rejectCells ? '<span class="tag tag-waste">含剔除</span>' : '') +
        `</div>` +
        `<div class="sel-row"><span>密度</span><strong>${density.toFixed(3)} g/单位</strong></div>` +
        `<div class="sel-row"><span>原始体积</span><strong>${s.rawVolume.toFixed(2)} 单位 · ${s.cells} 格</strong></div>` +
        `<div class="sel-row"><span>净重</span><strong>${s.netWeight.toFixed(3)} g</strong></div>` +
        `</div>`
      );
    })
    .join('');
  panel.innerHTML =
    `<div class="sel-title">颗粒 #${g.id}${rejectCells ? ' · 含破颗粒' : ''}</div>` +
    `<div class="sel-row"><span>实占格数</span><strong>${g.cells.toLocaleString()}</strong></div>` +
    `<div class="sel-row"><span>最小原格号</span><strong>${flat.toLocaleString()}</strong></div>` +
    `<div class="sel-row"><span>原点格</span><strong>(${x}, ${y}, ${z})</strong></div>` +
    `<div class="sel-row"><span>框内编号</span><strong>#${g.id} / ${active.objectCount}</strong></div>` +
    `<div class="mat-slices">${rows}</div>`;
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

/** Material rasters straight from an in-memory generated specimen. */
function rastersFromBuilt(built: BuiltSample): RasterBundle {
  const materialLabels = new Uint16Array(built.colors.length);
  for (let i = 0; i < built.colors.length; i++) materialLabels[i] = built.colors[i];
  const cellVolumes = new Float32Array(built.voxels.length);
  for (let i = 0; i < built.voxels.length; i++) {
    if (built.voxels[i] !== 0) cellVolumes[i] = 1;
  }
  return { materialLabels, rejects: built.rejects.slice(), cellVolumes };
}

/** Rasters from a decoded container, synthesizing labels when the file predates them. */
function rastersFromDecoded(
  decoded: { labels: Uint16Array; rejects: Uint8Array; volumes: Float32Array; voxels: Uint8Array },
  fallbackLabels: Uint32Array,
): RasterBundle {
  const total = decoded.voxels.length;
  const materialLabels = new Uint16Array(total);
  let hasLabels = false;
  for (let i = 0; i < total; i++) {
    if (decoded.labels[i] !== 0) { hasLabels = true; break; }
  }
  for (let i = 0; i < total; i++) {
    if (decoded.voxels[i] === 0) continue;
    // Files without original material labels fall back to the object id so a
    // touching-but-distinct grain still bags separately under 6-connectivity.
    materialLabels[i] = hasLabels ? decoded.labels[i] : fallbackLabels[i];
  }
  const cellVolumes = new Float32Array(total);
  let hasVolumes = false;
  for (let i = 0; i < total && !hasVolumes; i++) if (decoded.volumes[i] !== 0) hasVolumes = true;
  for (let i = 0; i < total; i++) {
    if (decoded.voxels[i] === 0) continue;
    cellVolumes[i] = hasVolumes ? decoded.volumes[i] : 1;
  }
  return { materialLabels, rejects: decoded.rejects.slice(), cellVolumes };
}

async function loadGenerated(desc: SampleDescriptor): Promise<void> {
  setBusy(true);
  setStatus(`生成样本 ${desc.name} …`);
  await delay(20);
  const built: BuiltSample = buildSample(desc);
  await labelAndInstall(built.dims, built.voxels, built.voxels, desc.name, rastersFromBuilt(built));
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
  await labelAndInstall(built.dims, built.voxels, built.voxels, '整箱 · 256³', rastersFromBuilt(built));
  setBusy(false);
}

async function relabelCurrent(): Promise<void> {
  if (!active || busy) return;
  setStatus(`按 ${currentConnectivity} 邻域重新标号 …`);
  const rasters: RasterBundle = {
    materialLabels: active.materialLabels,
    rejects: active.rejects,
    cellVolumes: active.cellVolumes,
  };
  await labelAndInstall(active.dims, active.voxels, active.frameVoxels, active.name, rasters);
}

/** Send a copy of the box to the worker and display the returned labels. */
async function labelAndInstall(
  dims: [number, number, number],
  voxels: Uint8Array,
  frameVoxels: Uint8Array,
  name: string,
  rastersOrFactory: RasterBundle | ((objectLabels: Uint32Array) => RasterBundle),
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

  const rasters = typeof rastersOrFactory === 'function'
    ? rastersOrFactory(result.labels)
    : rastersOrFactory;
  await installLabeled(dims, voxels, result.labels, result.counts, result.minIndex, result.objectCount, name, frameVoxels, rasters);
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
  const { transformVoxels, transformRaster } = await import('../core/transform.ts');
  const t = kind === 'reverse'
    ? { quarterTurns: 0 as const, axis: 'z' as const, reverseZ: true }
    : { quarterTurns: 1 as const, axis: 'z' as const, reverseZ: false };
  const beforeVolumes = Array.from(active.counts).slice(1).sort((a, b) => a - b) as number[];
  const transformed = transformVoxels(active.dims, active.voxels, t);
  const mat = transformRaster(active.dims, active.materialLabels, t, Uint16Array);
  const rej = transformRaster(active.dims, active.rejects, t, Uint8Array);
  const vol = transformRaster(active.dims, active.cellVolumes, t, Float32Array);
  const rasters: RasterBundle = {
    materialLabels: mat.data,
    rejects: rej.data,
    cellVolumes: vol.data,
  };
  await labelAndInstall(transformed.dims, transformed.voxels, active.frameVoxels, active.name, rasters);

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
    await labelAndInstall(decoded.dims, decoded.voxels, decoded.voxels, decoded.name || file.name, (objectLabels) =>
      rastersFromDecoded(decoded, objectLabels));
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
