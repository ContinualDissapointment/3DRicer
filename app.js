import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DecalGeometry } from 'three/addons/geometries/DecalGeometry.js';

// ─── DOM refs ───
const canvas = document.getElementById('canvas');
const dropzone = document.getElementById('dropzone');
const fileInput = document.getElementById('file-input');
const cropOverlay = document.getElementById('crop-overlay');
const cropCanvas = document.getElementById('crop-canvas');
const cropCtx = cropCanvas.getContext('2d');
const instructions = document.getElementById('instructions');
const toleranceInput = document.getElementById('crop-tolerance');

// ─── Scene ───
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true });
renderer.setPixelRatio(window.devicePixelRatio);
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.2;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x1a1a1a);

const camera = new THREE.PerspectiveCamera(45, window.innerWidth / window.innerHeight, 0.01, 5);
camera.position.set(0, 0.05, 0.35);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.target.set(0, 0, 0);
controls.update();

// ─── Lights ───
const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
scene.add(ambientLight);
const dirLight = new THREE.DirectionalLight(0xffffff, 1.2);
dirLight.position.set(0.5, 1, 0.8);
scene.add(dirLight);
let lightsOn = true;

// ─── Status helper ───
const statusEl = document.createElement('div');
statusEl.id = 'status';
document.body.appendChild(statusEl);
let statusTimer;
let stickyStatus = null; // message shown again once a temporary one fades
function showStatus(msg, { sticky = false, error = false } = {}) {
  if (sticky) stickyStatus = msg;
  statusEl.textContent = msg;
  statusEl.classList.toggle('error', error);
  statusEl.style.opacity = '1';
  clearTimeout(statusTimer);
  if (sticky) return;
  statusTimer = setTimeout(() => {
    if (stickyStatus) {
      statusEl.textContent = stickyStatus;
      statusEl.classList.remove('error');
    } else {
      statusEl.style.opacity = '0';
    }
  }, 2500);
}
function clearSticky() {
  stickyStatus = null;
  statusEl.style.opacity = '0';
}

// Let the browser paint (e.g. a status message) before doing blocking work.
const nextPaint = () => new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));

// ─── Load model ───
let model = null;
let controllerMeshes = []; // all meshes for raycasting
const loader = new GLTFLoader();
const modelPath = 'models/sony_ps5_dualsense_controller(1)/scene.gltf';

function loadModel(url, label) {
  showStatus('Loading model…', { sticky: true });
  loader.load(url, (gltf) => {
    // Replacing the model: decals are projected onto the old meshes, so drop them.
    if (model) {
      clearAllDecals();
      scene.remove(model);
    }
    model = gltf.scene;

    // Normalize model size and center it
    const box = new THREE.Box3().setFromObject(model);
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    const targetSize = 0.2;
    model.scale.multiplyScalar(targetSize / maxDim);
    box.setFromObject(model);
    model.position.sub(box.getCenter(new THREE.Vector3()));

    scene.add(model);
    model.updateMatrixWorld(true);

    const allMeshes = [];
    model.traverse((child) => {
      if (child.isMesh) allMeshes.push(child);
    });
    controllerMeshes = allMeshes;

    buildColorPickers(allMeshes);
    clearSticky();
    showStatus('Model loaded');
  }, undefined, (err) => {
    console.error(err);
    showStatus(`Couldn't load ${label}. Drop a .glb controller model onto the page to load one.`, { sticky: true, error: true });
  });
}
loadModel(modelPath, modelPath);

// ─── Sidebar toggle ───
const sidebar = document.getElementById('sidebar');
const sidebarToggle = document.getElementById('sidebar-toggle');
function setSidebarOpen(open) {
  sidebar.classList.toggle('open', open);
  sidebarToggle.textContent = open ? '◀ Colors & Layers' : '▶ Colors & Layers';
}
sidebarToggle.addEventListener('click', () => setSidebarOpen(!sidebar.classList.contains('open')));
setSidebarOpen(false);

// ─── Section Color Picker ───
const sectionMap = {
  'Back Shell': 'Back_Baseq',
  'Front Shell': 'Front_Base',
  'Joystick Caps': 'Thumb_Top',
  'Triggers': 'Trigger_Buttons',
  'Side Panels': 'Side_Panels',
  'Front Panel': 'Front_Panel',
  'Buttons': 'Buttons',
  'PS Logo': 'Logo',
  'Light Bar': 'Emmissive',
  'Port': 'Port',
};

let matMeshMap = {};

function buildColorPickers(meshes) {
  const container = document.getElementById('color-inputs');
  container.innerHTML = '';
  // Map material names to meshes (multiple meshes can share a material name)
  matMeshMap = {};
  meshes.forEach(m => {
    const name = m.material?.name || '';
    if (!matMeshMap[name]) matMeshMap[name] = [];
    matMeshMap[name].push(m);
  });

  for (const [label, matName] of Object.entries(sectionMap)) {
    const targets = matMeshMap[matName];
    if (!targets || targets.length === 0) continue;

    // Clone materials so we can tint independently
    targets.forEach(m => {
      if (!m._originalMaterial) {
        m._originalMaterial = m.material;
        m.material = m.material.clone();
      }
    });
    // Start the picker at the section's real colour, not always white.
    const originalHex = '#' + targets[0]._originalMaterial.color.getHexString();

    const row = document.createElement('div');
    row.className = 'color-row';
    const lbl = document.createElement('label');
    lbl.textContent = label;
    const input = document.createElement('input');
    input.type = 'color';
    input.value = originalHex;
    const reset = document.createElement('button');
    reset.className = 'color-reset';
    reset.textContent = '↺';
    reset.title = 'Reset to original';

    const apply = () => {
      const isOriginal = input.value.toLowerCase() === originalHex.toLowerCase();
      targets.forEach(m => {
        m.material.color.set(input.value);
        // When tinting, remove the base color map so the color isn't
        // multiplied against a dark texture. Restore it at the original colour.
        m.material.map = isOriginal ? m._originalMaterial.map : null;
        m.material.needsUpdate = true;
      });
      reset.disabled = isOriginal;
    };
    input.addEventListener('input', apply);
    reset.addEventListener('click', () => { input.value = originalHex; apply(); });
    reset.disabled = true;

    row.appendChild(lbl);
    row.appendChild(input);
    row.appendChild(reset);
    container.appendChild(row);
  }
}

// ─── Resize ───
window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ─── Animation loop ───
function animate() {
  requestAnimationFrame(animate);
  controls.update();
  renderer.render(scene, camera);
}
animate();

// ─── Toolbar ───
document.getElementById('btn-import').addEventListener('click', () => fileInput.click());

document.getElementById('btn-light').addEventListener('click', () => {
  lightsOn = !lightsOn;
  ambientLight.intensity = lightsOn ? 0.6 : 0.15;
  dirLight.intensity = lightsOn ? 1.2 : 0.1;
  showStatus(lightsOn ? 'Lights on' : 'Lights dimmed');
});

document.getElementById('btn-reset').addEventListener('click', () => {
  camera.position.set(0, 0.05, 0.35);
  controls.target.set(0, 0, 0);
  controls.update();
  showStatus('View reset');
});

document.getElementById('btn-clear').addEventListener('click', () => {
  if (decals.length === 0) return;
  if (!confirm(`Remove all ${decals.length} decal(s)? This can't be undone.`)) return;
  clearAllDecals();
  showStatus('Decals cleared');
});

// Warn before closing/reloading the tab with work on it (nothing is saved).
window.addEventListener('beforeunload', (e) => {
  if (decals.length > 0) {
    e.preventDefault();
    e.returnValue = '';
  }
});

// ─── Instructions ───
// (Initial visibility and the "Got it" button are handled by the inline script
// in index.html, so they work before this module has loaded.)
function dismissInstructions() {
  instructions.classList.add('hidden');
  localStorage.setItem('3dricer-visited', '1');
}
document.getElementById('btn-help').addEventListener('click', () => instructions.classList.remove('hidden'));

// ═══════════════════════════════════════════════
// IMPORT (images → crop UI, .glb/.gltf → model)
// ═══════════════════════════════════════════════
function isModelFile(file) {
  return /\.(glb|gltf)$/i.test(file.name || '');
}

function handleFile(file) {
  if (!file) return;
  if (isModelFile(file)) {
    const url = URL.createObjectURL(file);
    loadModel(url, file.name);
    return;
  }
  if (!file.type.startsWith('image/')) {
    showStatus('Not an image or .glb model', { error: true });
    return;
  }
  if (!cropOverlay.classList.contains('hidden')) {
    showStatus('Finish or cancel the current image first');
    return;
  }
  const reader = new FileReader();
  reader.onload = (e) => {
    const img = new Image();
    img.onload = () => openCropUI(img);
    img.onerror = () => showStatus("Couldn't read that image", { error: true });
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

// Drag & drop — only react to files being dragged in (not e.g. layer reordering).
const draggingFiles = (e) => Array.from(e.dataTransfer?.types || []).includes('Files');
let dragDepth = 0;
document.addEventListener('dragenter', (e) => {
  if (!draggingFiles(e)) return;
  e.preventDefault();
  dragDepth++;
  dropzone.classList.add('active');
});
document.addEventListener('dragover', (e) => {
  if (!draggingFiles(e)) return;
  e.preventDefault();
});
document.addEventListener('dragleave', (e) => {
  if (!draggingFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (dragDepth === 0) dropzone.classList.remove('active');
});
document.addEventListener('drop', (e) => {
  dragDepth = 0;
  dropzone.classList.remove('active');
  if (!draggingFiles(e)) return;
  e.preventDefault();
  handleFile(e.dataTransfer.files[0]);
});

fileInput.addEventListener('change', () => {
  if (fileInput.files[0]) handleFile(fileInput.files[0]);
  fileInput.value = '';
});

// Paste
document.addEventListener('paste', (e) => {
  const items = e.clipboardData?.items;
  if (!items) return;
  for (const item of items) {
    if (item.type.startsWith('image/')) {
      handleFile(item.getAsFile());
      return;
    }
  }
});

// ═══════════════════════════════════════════════
// CROP UI
// ═══════════════════════════════════════════════
let cropImg = null;
let cropRect = { x: 0, y: 0, w: 0, h: 0 };
let cropDragging = false;
let cropStart = { x: 0, y: 0 };
let wandActive = false;
let cropActive = false;
let cropWorkCanvas = null;
let cropWorkCtx = null;
let wandUndoStack = [];   // ImageData snapshots before each wand op
let wandRedoStack = [];
let lastWandClick = null;  // { x, y } for live tolerance replay
const WAND_HISTORY_BYTES = 256 * 1024 * 1024; // cap undo memory

function openCropUI(img) {
  cropImg = img;
  cropOverlay.classList.remove('hidden');
  controls.enabled = false;

  // Size canvas to fit image within viewport
  const maxW = window.innerWidth * 0.8;
  const maxH = window.innerHeight * 0.7;
  const scale = Math.min(maxW / img.width, maxH / img.height, 1);
  cropCanvas.width = Math.max(1, Math.round(img.width * scale));
  cropCanvas.height = Math.max(1, Math.round(img.height * scale));
  cropCanvas._scale = cropCanvas.width / img.width;

  // Init full-res work canvas for wand transparency
  cropWorkCanvas = document.createElement('canvas');
  cropWorkCanvas.width = img.width;
  cropWorkCanvas.height = img.height;
  cropWorkCtx = cropWorkCanvas.getContext('2d', { willReadFrequently: true });
  cropWorkCtx.drawImage(img, 0, 0);

  // Reset wand state
  wandActive = false;
  cropActive = false;
  wandUndoStack = [];
  wandRedoStack = [];
  lastWandClick = null;
  document.getElementById('crop-wand').classList.remove('active');
  document.getElementById('crop-toggle').classList.remove('active');
  document.getElementById('crop-tolerance-label').classList.add('hidden');
  cropCanvas.classList.remove('wand-active');

  // Default crop: full image (crop is opt-in)
  cropRect = { x: 0, y: 0, w: img.width, h: img.height };
  drawCrop();
}

function closeCropUI() {
  cropOverlay.classList.add('hidden');
  controls.enabled = true;
  cropDragging = false;
  cropWorkCanvas = null;
  cropWorkCtx = null;
  wandUndoStack = [];
  wandRedoStack = [];
  lastWandClick = null;
}

function drawCrop() {
  const s = cropCanvas._scale;
  const src = cropWorkCanvas || cropImg;
  cropCtx.clearRect(0, 0, cropCanvas.width, cropCanvas.height);
  drawCheckerboard(cropCtx, cropCanvas.width, cropCanvas.height);
  cropCtx.drawImage(src, 0, 0, cropCanvas.width, cropCanvas.height);

  if (cropActive) {
    // Darken outside crop
    cropCtx.fillStyle = 'rgba(0,0,0,0.6)';
    cropCtx.fillRect(0, 0, cropCanvas.width, cropCanvas.height);
    // Draw cropped area bright (with checkerboard)
    cropCtx.save();
    cropCtx.beginPath();
    cropCtx.rect(cropRect.x * s, cropRect.y * s, cropRect.w * s, cropRect.h * s);
    cropCtx.clip();
    drawCheckerboard(cropCtx, cropCanvas.width, cropCanvas.height);
    cropCtx.drawImage(src,
      cropRect.x, cropRect.y, cropRect.w, cropRect.h,
      cropRect.x * s, cropRect.y * s, cropRect.w * s, cropRect.h * s
    );
    cropCtx.restore();
    // Border
    cropCtx.strokeStyle = '#508cff';
    cropCtx.lineWidth = 2;
    cropCtx.strokeRect(cropRect.x * s, cropRect.y * s, cropRect.w * s, cropRect.h * s);
    // Corner handles
    const corners = [
      [cropRect.x, cropRect.y],
      [cropRect.x + cropRect.w, cropRect.y],
      [cropRect.x, cropRect.y + cropRect.h],
      [cropRect.x + cropRect.w, cropRect.y + cropRect.h],
    ];
    cropCtx.fillStyle = '#508cff';
    corners.forEach(([cx, cy]) => {
      cropCtx.fillRect(cx * s - 5, cy * s - 5, 10, 10);
    });
  }
}

function drawCheckerboard(ctx, w, h) {
  const size = 8;
  ctx.fillStyle = '#444';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#555';
  for (let y = 0; y < h; y += size) {
    for (let x = 0; x < w; x += size) {
      if ((Math.floor(x / size) + Math.floor(y / size)) % 2 === 0) {
        ctx.fillRect(x, y, size, size);
      }
    }
  }
}

// Mouse position in full-resolution image pixels. Uses the canvas's on-screen
// size, so it stays right if CSS shrinks the canvas (e.g. window resized).
function cropPointer(e) {
  const rect = cropCanvas.getBoundingClientRect();
  const x = e.clientX - rect.left - cropCanvas.clientLeft;
  const y = e.clientY - rect.top - cropCanvas.clientTop;
  return {
    x: x * (cropImg.width / cropCanvas.clientWidth),
    y: y * (cropImg.height / cropCanvas.clientHeight),
  };
}

// ─── Crop Toggle ───
document.getElementById('crop-toggle').addEventListener('click', () => {
  cropActive = !cropActive;
  document.getElementById('crop-toggle').classList.toggle('active', cropActive);
  if (cropActive) {
    // Turning crop on switches the wand off, so clicks on the image do what you expect.
    setWandActive(false);
    // Initialize crop to center 80% when first activated
    const margin = 0.1;
    cropRect = {
      x: cropImg.width * margin,
      y: cropImg.height * margin,
      w: cropImg.width * (1 - 2 * margin),
      h: cropImg.height * (1 - 2 * margin)
    };
  } else {
    // Reset to full image
    cropRect = { x: 0, y: 0, w: cropImg.width, h: cropImg.height };
  }
  drawCrop();
});

// ─── Magic Wand ───
function setWandActive(on) {
  wandActive = on;
  document.getElementById('crop-wand').classList.toggle('active', wandActive);
  document.getElementById('crop-tolerance-label').classList.toggle('hidden', !wandActive);
  cropCanvas.classList.toggle('wand-active', wandActive);
}
document.getElementById('crop-wand').addEventListener('click', () => setWandActive(!wandActive));

function floodFill(imageData, startX, startY, tolerance) {
  const { width, height, data } = imageData;
  const idx = (startY * width + startX) * 4;
  const seedR = data[idx], seedG = data[idx + 1], seedB = data[idx + 2];
  const visited = new Uint8Array(width * height);
  const stack = [startX, startY];
  const tol = tolerance * 2.55;

  while (stack.length > 0) {
    const y = stack.pop();
    const x = stack.pop();
    if (x < 0 || x >= width || y < 0 || y >= height) continue;
    const pi = y * width + x;
    if (visited[pi]) continue;
    visited[pi] = 1;
    const i = pi * 4;
    const dr = data[i] - seedR, dg = data[i + 1] - seedG, db = data[i + 2] - seedB;
    const dist = Math.sqrt(dr * dr + dg * dg + db * db);
    if (dist > tol) continue;
    data[i + 3] = 0;
    stack.push(x + 1, y, x - 1, y, x, y + 1, x, y - 1);
  }
}

function snapshot() {
  return cropWorkCtx.getImageData(0, 0, cropWorkCanvas.width, cropWorkCanvas.height);
}

function pushWandUndo(state) {
  wandUndoStack.push(state);
  // Each snapshot is a full-resolution copy; keep total history bounded.
  const maxEntries = Math.max(3, Math.floor(WAND_HISTORY_BYTES / state.data.byteLength));
  while (wandUndoStack.length > maxEntries) wandUndoStack.shift();
}

// Undo/redo for wand operations
function wandUndo() {
  if (wandUndoStack.length === 0) return;
  wandRedoStack.push(snapshot());
  cropWorkCtx.putImageData(wandUndoStack.pop(), 0, 0);
  // The tolerance slider re-runs "the last click"; after undo/redo that click
  // no longer matches the top of the undo stack, so stop replaying it.
  lastWandClick = null;
  drawCrop();
  showStatus('Undo');
}

function wandRedo() {
  if (wandRedoStack.length === 0) return;
  pushWandUndo(snapshot());
  cropWorkCtx.putImageData(wandRedoStack.pop(), 0, 0);
  lastWandClick = null;
  drawCrop();
  showStatus('Redo');
}

// Live tolerance: when slider changes, undo the last wand op and redo it with new tolerance
toleranceInput.addEventListener('input', (e) => {
  document.getElementById('crop-tolerance-val').textContent = e.target.value;
  if (!lastWandClick || wandUndoStack.length === 0) return;
  // Restore state from before the last click, then re-apply with new tolerance
  const beforeLast = wandUndoStack[wandUndoStack.length - 1];
  cropWorkCtx.putImageData(beforeLast, 0, 0);
  const tolerance = parseInt(e.target.value, 10);
  const imgData = snapshot();
  floodFill(imgData, lastWandClick.x, lastWandClick.y, tolerance);
  cropWorkCtx.putImageData(imgData, 0, 0);
  wandRedoStack = [];
  drawCrop();
});

let cropHandle = null;

cropCanvas.addEventListener('mousedown', (e) => {
  if (e.button !== 0) return;
  const p = cropPointer(e);

  if (wandActive && cropWorkCanvas) {
    const fx = Math.floor(p.x);
    const fy = Math.floor(p.y);
    if (fx >= 0 && fx < cropWorkCanvas.width && fy >= 0 && fy < cropWorkCanvas.height) {
      const before = snapshot();
      pushWandUndo(before);
      wandRedoStack = [];
      lastWandClick = { x: fx, y: fy };
      const imgData = snapshot();
      floodFill(imgData, fx, fy, parseInt(toleranceInput.value, 10));
      cropWorkCtx.putImageData(imgData, 0, 0);
      drawCrop();
      showStatus('Background removed (Ctrl+Z to undo, slider adjusts)');
    }
    return;
  }

  // Only allow crop interaction when crop mode is active
  if (!cropActive) return;
  e.preventDefault();

  const mx = p.x, my = p.y;
  const s = cropCanvas._scale;
  const threshold = 12 / s;
  const r = cropRect;
  if (Math.abs(mx - r.x) < threshold && Math.abs(my - r.y) < threshold) cropHandle = 'tl';
  else if (Math.abs(mx - (r.x + r.w)) < threshold && Math.abs(my - r.y) < threshold) cropHandle = 'tr';
  else if (Math.abs(mx - r.x) < threshold && Math.abs(my - (r.y + r.h)) < threshold) cropHandle = 'bl';
  else if (Math.abs(mx - (r.x + r.w)) < threshold && Math.abs(my - (r.y + r.h)) < threshold) cropHandle = 'br';
  else if (mx > r.x && mx < r.x + r.w && my > r.y && my < r.y + r.h) cropHandle = 'move';
  else {
    // Start a new selection from this point; it can be dragged in any direction.
    const cx = Math.max(0, Math.min(cropImg.width, mx));
    const cy = Math.max(0, Math.min(cropImg.height, my));
    cropRect = { x: cx, y: cy, w: 0, h: 0 };
    cropHandle = 'br';
  }
  cropStart = { x: mx, y: my, rect: { ...cropRect } };
  cropDragging = true;
});

// Listen on window so the drag keeps working when the pointer leaves the canvas.
window.addEventListener('mousemove', (e) => {
  if (!cropDragging || !cropActive) return;
  const p = cropPointer(e);
  const dx = p.x - cropStart.x;
  const dy = p.y - cropStart.y;
  const orig = cropStart.rect;
  const W = cropImg.width, H = cropImg.height;

  if (cropHandle === 'move') {
    cropRect.x = Math.max(0, Math.min(W - orig.w, orig.x + dx));
    cropRect.y = Math.max(0, Math.min(H - orig.h, orig.y + dy));
  } else {
    // Move only the edges this handle owns, clamp each edge to the image,
    // then normalise so dragging past the opposite edge flips the box.
    let l = orig.x, t = orig.y, r = orig.x + orig.w, b = orig.y + orig.h;
    if (cropHandle.includes('l')) l += dx; else r += dx;
    if (cropHandle.includes('t')) t += dy; else b += dy;
    l = Math.max(0, Math.min(W, l)); r = Math.max(0, Math.min(W, r));
    t = Math.max(0, Math.min(H, t)); b = Math.max(0, Math.min(H, b));
    cropRect = {
      x: Math.min(l, r), y: Math.min(t, b),
      w: Math.abs(r - l), h: Math.abs(b - t),
    };
  }
  drawCrop();
});

window.addEventListener('mouseup', () => { cropDragging = false; });

function applyCrop() {
  // Integer pixel rect, at least 1×1
  const x = Math.round(cropRect.x), y = Math.round(cropRect.y);
  const w = Math.round(cropRect.w), h = Math.round(cropRect.h);
  if (w < 2 || h < 2) {
    showStatus('Crop area is too small', { error: true });
    return;
  }
  // Extract cropped region from work canvas (preserves wand transparency)
  const src = cropWorkCanvas || cropImg;
  const tempCanvas = document.createElement('canvas');
  tempCanvas.width = w;
  tempCanvas.height = h;
  tempCanvas.getContext('2d').drawImage(src, x, y, w, h, 0, 0, w, h);

  if (placingTexture) placingTexture.dispose();
  const tex = new THREE.CanvasTexture(tempCanvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapS = THREE.RepeatWrapping; // needed for flipping via negative repeat
  tex.wrapT = THREE.RepeatWrapping;
  placingTexture = tex;
  placingThumbnail = tempCanvas.toDataURL('image/png');
  placingAspect = w / h;
  closeCropUI();
  document.body.classList.add('placing');
  showStatus('Click on the controller to place the decal — Esc to cancel', { sticky: true });
}

function cancelPlacing() {
  if (placingTexture) placingTexture.dispose();
  placingTexture = null;
  placingThumbnail = null;
  placingAspect = 1;
  document.body.classList.remove('placing');
  clearSticky();
}

document.getElementById('crop-confirm').addEventListener('click', applyCrop);
document.getElementById('crop-cancel').addEventListener('click', closeCropUI);

// ═══════════════════════════════════════════════
// DECALS
// ═══════════════════════════════════════════════
let placingTexture = null;
let placingThumbnail = null;
let placingAspect = 1;
let decals = [];
let selectedDecal = null;
let decalCounter = 0; // for stable names ("Decal 3" stays "Decal 3")
const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();
const DECAL_OFFSET = 0.0003;
const selectionOutline = new THREE.LineSegments(
  new THREE.BufferGeometry(),
  new THREE.LineBasicMaterial({ color: 0x508cff })
);
selectionOutline.renderOrder = 10000;
selectionOutline.visible = false;
scene.add(selectionOutline);

function getMouseNDC(e) {
  const rect = canvas.getBoundingClientRect();
  mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
  mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
}

function raycastController(e) {
  if (controllerMeshes.length === 0) return null;
  getMouseNDC(e);
  raycaster.setFromCamera(mouse, camera);
  const hits = raycaster.intersectObjects(controllerMeshes, false);
  if (hits.length === 0) return null;
  hits[0].worldNormal = hitNormal(hits[0], raycaster.ray.direction);
  return hits[0];
}

// World-space surface normal at a raycast hit (normal matrix handles non-uniform
// scale). The face normal comes from triangle winding, which is inverted on
// mirrored (negative-scale) or inside-out parts, so always turn it towards the
// viewer; otherwise the decal projects from inside the part.
function hitNormal(hit, rayDir) {
  const nm = new THREE.Matrix3().getNormalMatrix(hit.object.matrixWorld);
  const n = hit.face.normal.clone().applyMatrix3(nm).normalize();
  if (n.dot(rayDir) > 0) n.negate();
  return n;
}

// The visible decal under the cursor, ignoring decals hidden behind the
// controller (e.g. on the far side) and preferring the top layer.
function pickDecal(e) {
  const candidates = decals.filter(d => d.visible);
  if (candidates.length === 0) return null;
  getMouseNDC(e);
  raycaster.setFromCamera(mouse, camera);
  const surface = raycaster.intersectObjects(controllerMeshes, false)[0];
  const limit = surface ? surface.distance + 0.002 : Infinity;
  let best = null;
  for (const d of candidates) {
    const hit = raycaster.intersectObject(d.mesh, false)[0];
    if (!hit || hit.distance > limit) continue;
    if (!best || (d.layer || 0) > (best.layer || 0)) best = d;
  }
  return best;
}

function decalOrientation(position, normal, rotation) {
  const dummy = new THREE.Object3D();
  dummy.position.copy(position);
  // lookAt() is undefined when the normal is parallel to "up" (top/bottom
  // faces), which makes the decal spin. Use the axis pointing away from the
  // front there, which matches the orientation just off-vertical and keeps the
  // image upright when seen from the front.
  if (Math.abs(normal.y) > 0.99) dummy.up.set(0, 0, -Math.sign(normal.y));
  dummy.lookAt(position.clone().add(normal));
  const orient = new THREE.Euler().copy(dummy.rotation);
  orient.z += rotation;
  return orient;
}

function buildDecalGeometry(decal) {
  const orient = decalOrientation(decal.position, decal.normal, decal.rotation);
  decal.orient = orient;
  const a = decal.aspect;
  const sW = a >= 1 ? decal.size : decal.size * a;
  const sH = a >= 1 ? decal.size / a : decal.size;
  // Project onto the mesh the decal sits on (not whichever mesh was clicked last).
  const geom = new DecalGeometry(decal.hit.object, decal.position, orient, new THREE.Vector3(sW, sH, decal.size));

  // DecalGeometry projects through the whole box, so big decals also land on
  // surfaces facing away (the far side of thin parts). Keep only triangles
  // facing the projector, and nudge them outward to prevent z-fighting.
  const pos = geom.getAttribute('position');
  const nrm = geom.getAttribute('normal');
  const uv = geom.getAttribute('uv');
  const outP = [], outN = [], outU = [];
  const n = new THREE.Vector3();
  for (let i = 0; i < pos.count; i += 3) {
    n.set(0, 0, 0);
    for (let k = 0; k < 3; k++) n.x += nrm.getX(i + k), n.y += nrm.getY(i + k), n.z += nrm.getZ(i + k);
    if (n.dot(decal.normal) <= 0) continue;
    for (let k = 0; k < 3; k++) {
      const j = i + k;
      outP.push(
        pos.getX(j) + nrm.getX(j) * DECAL_OFFSET,
        pos.getY(j) + nrm.getY(j) * DECAL_OFFSET,
        pos.getZ(j) + nrm.getZ(j) * DECAL_OFFSET
      );
      outN.push(nrm.getX(j), nrm.getY(j), nrm.getZ(j));
      outU.push(uv.getX(j), uv.getY(j));
    }
  }
  geom.dispose();
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(outP, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(outN, 3));
  out.setAttribute('uv', new THREE.Float32BufferAttribute(outU, 2));
  return out;
}

function applyFlip(decal) {
  const t = decal.texture;
  t.repeat.set(decal.flipH ? -1 : 1, decal.flipV ? -1 : 1);
  t.offset.set(decal.flipH ? 1 : 0, decal.flipV ? 1 : 0);
}

function topLayer() {
  return decals.reduce((m, d) => Math.max(m, d.layer || 0), -1);
}

function placeDecal(hit, texture, size = 0.04, rotation = 0, aspect = 1) {
  const decal = {
    id: ++decalCounter,
    position: hit.point.clone(),
    normal: hit.worldNormal.clone(),
    size, rotation, texture, hit,
    flipH: false, flipV: false, aspect,
    layer: topLayer() + 1, // new decals go on top
    visible: true,
    thumbnail: placingThumbnail,
  };
  // One material + texture per decal for its whole life; rebuilds only swap geometry.
  const material = new THREE.MeshStandardMaterial({
    map: texture,
    transparent: true,
    depthTest: true,
    depthWrite: false,
  });
  decal.mesh = new THREE.Mesh(buildDecalGeometry(decal), material);
  decal.mesh.renderOrder = decal.layer;
  scene.add(decal.mesh);
  decals.push(decal);
  refreshLayersPanel();
  return decal;
}

function rebuildDecal(decal) {
  decal.mesh.geometry.dispose();
  decal.mesh.geometry = buildDecalGeometry(decal);
  applyFlip(decal);
  decal.mesh.renderOrder = decal.layer || 0;
  decal.mesh.visible = decal.visible !== false;
  if (decal === selectedDecal) updateSelectionOutline();
}

function disposeDecal(decal) {
  scene.remove(decal.mesh);
  decal.mesh.geometry.dispose();
  decal.mesh.material.dispose();
  decal.texture.dispose();
}

function removeDecal(decal) {
  disposeDecal(decal);
  decals = decals.filter(d => d !== decal);
  if (selectedDecal === decal) selectDecal(null);
  refreshLayersPanel();
}

function clearAllDecals() {
  decals.forEach(disposeDecal);
  decals = [];
  selectDecal(null);
  refreshLayersPanel();
}

function updateSelectionOutline() {
  selectionOutline.geometry.dispose();
  if (!selectedDecal || selectedDecal.visible === false) {
    selectionOutline.visible = false;
    selectionOutline.geometry = new THREE.BufferGeometry();
    return;
  }
  // Boundary edges plus sharp creases of the decal patch.
  selectionOutline.geometry = new THREE.EdgesGeometry(selectedDecal.mesh.geometry, 30);
  selectionOutline.visible = true;
}

function selectDecal(decal) {
  selectedDecal = decal;
  updateSelectionOutline();
}

function setLayersFromOrder(order) {
  // order: top of list first; reassign unique contiguous layers
  order.forEach((d, i) => {
    d.layer = order.length - 1 - i;
    d.mesh.renderOrder = d.layer;
  });
}

function moveSelectedLayer(direction) { // +1 = up (towards top), -1 = down
  const order = [...decals].sort((a, b) => (b.layer || 0) - (a.layer || 0));
  const idx = order.indexOf(selectedDecal);
  const newIdx = idx - direction;
  if (newIdx < 0 || newIdx >= order.length) return;
  order.splice(idx, 1);
  order.splice(newIdx, 0, selectedDecal);
  setLayersFromOrder(order);
  refreshLayersPanel();
  showStatus(`Decal ${selectedDecal.id}: layer ${order.length - newIdx} of ${order.length}`);
}

// ─── Click handling ───
let isDraggingDecal = false;
let mouseDownPos = { x: 0, y: 0 };
let pendingDragHit = null;
let dragFrame = 0;

canvas.addEventListener('mousedown', (e) => {
  mouseDownPos = { x: e.clientX, y: e.clientY };
  if (e.button !== 0) return;

  // Start dragging the selected decal if it's what's under the cursor
  if (selectedDecal && !placingTexture && pickDecal(e) === selectedDecal) {
    isDraggingDecal = true;
    controls.enabled = false;
  }
});

canvas.addEventListener('mousemove', (e) => {
  if (!isDraggingDecal || !selectedDecal) return;
  const hit = raycastController(e);
  if (!hit) return;
  // Rebuilding a decal re-projects it against the whole mesh, so do it at
  // most once per frame instead of on every mouse event.
  pendingDragHit = hit;
  if (dragFrame) return;
  dragFrame = requestAnimationFrame(() => {
    dragFrame = 0;
    if (!pendingDragHit || !selectedDecal) return;
    selectedDecal.position.copy(pendingDragHit.point);
    selectedDecal.normal.copy(pendingDragHit.worldNormal);
    selectedDecal.hit = pendingDragHit;
    pendingDragHit = null;
    rebuildDecal(selectedDecal);
  });
});

function endDecalDrag() {
  if (!isDraggingDecal) return false;
  isDraggingDecal = false;
  controls.enabled = true;
  return true;
}
// Catch releases outside the canvas too, so the drag can't get stuck.
window.addEventListener('mouseup', (e) => { if (e.target !== canvas) endDecalDrag(); });

canvas.addEventListener('mouseup', (e) => {
  if (endDecalDrag()) return;

  // Only act on clicks (not drags)
  const dist = Math.hypot(e.clientX - mouseDownPos.x, e.clientY - mouseDownPos.y);
  if (dist > 5) return;
  if (e.button !== 0) return;

  // Placing mode
  if (placingTexture) {
    const hit = raycastController(e);
    if (hit) {
      const decal = placeDecal(hit, placingTexture, 0.04, 0, placingAspect);
      placingTexture = null; // now owned by the decal
      cancelPlacing();
      selectDecal(decal);
      refreshLayersPanel();
      showStatus('Decal placed! Ctrl+Scroll resize, R/E rotate, H/V flip, Del remove');
    }
    return;
  }

  // Select/deselect existing decal
  const picked = pickDecal(e);
  selectDecal(picked);
  refreshLayersPanel();
  if (picked) showStatus(`Decal ${picked.id} selected — drag to move, Ctrl+Scroll resize, R/E/H/V/Del`);
});

// ─── Scroll to resize ───
// Intercept wheel BEFORE OrbitControls gets it
renderer.domElement.addEventListener('wheel', (e) => {
  if (selectedDecal && e.ctrlKey) {
    e.preventDefault();
    e.stopImmediatePropagation();
    const delta = e.deltaY > 0 ? -0.003 : 0.003;
    selectedDecal.size = Math.max(0.005, Math.min(0.15, selectedDecal.size + delta));
    rebuildDecal(selectedDecal);
  }
}, { passive: false, capture: true });

// ─── Keyboard ───
// True when a key press belongs to a text field (colour pickers, sliders and
// buttons don't count, so shortcuts keep working after using them).
function isTyping(e) {
  const t = e.target;
  if (!t) return false;
  if (t.tagName === 'INPUT') return !['color', 'range', 'button', 'checkbox', 'radio', 'file'].includes(t.type);
  return t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable;
}

document.addEventListener('keydown', (e) => {
  // Help popup: Esc / Enter close it, and nothing else reacts while it's open.
  if (!instructions.classList.contains('hidden')) {
    if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); dismissInstructions(); }
    return;
  }

  // Crop window: its own shortcuts only.
  if (!cropOverlay.classList.contains('hidden')) {
    const mod = e.ctrlKey || e.metaKey;
    if (e.key === 'Escape') { e.preventDefault(); closeCropUI(); }
    else if (e.key === 'Enter' && !isTyping(e)) { e.preventDefault(); applyCrop(); }
    else if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); wandUndo(); }
    else if (mod && ((e.key.toLowerCase() === 'z' && e.shiftKey) || e.key.toLowerCase() === 'y')) { e.preventDefault(); wandRedo(); }
    return;
  }

  if (e.key === 'Escape') {
    if (placingTexture) { cancelPlacing(); showStatus('Placement cancelled'); }
    else if (selectedDecal) { selectDecal(null); refreshLayersPanel(); }
    return;
  }

  // Decal shortcuts: plain keys only, so Ctrl+V (paste), Ctrl+R (reload) etc.
  // don't also flip/rotate the selected decal.
  if (!selectedDecal || e.ctrlKey || e.metaKey || e.altKey || isTyping(e)) return;
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;

  if (key === 'r' || key === 'e') {
    selectedDecal.rotation += (key === 'r' ? 1 : -1) * Math.PI / 12;
    rebuildDecal(selectedDecal);
    showStatus('Rotated');
  } else if (key === 'h' || key === 'v') {
    if (key === 'h') selectedDecal.flipH = !selectedDecal.flipH;
    else selectedDecal.flipV = !selectedDecal.flipV;
    applyFlip(selectedDecal);
    refreshLayersPanel();
    showStatus(key === 'h' ? 'Flipped horizontally' : 'Flipped vertically');
  } else if (key === 'ArrowUp' || key === ']') {
    e.preventDefault();
    moveSelectedLayer(+1);
  } else if (key === 'ArrowDown' || key === '[') {
    e.preventDefault();
    moveSelectedLayer(-1);
  } else if (key === 'Delete' || key === 'Backspace') {
    e.preventDefault();
    const id = selectedDecal.id;
    removeDecal(selectedDecal);
    showStatus(`Decal ${id} removed`);
  }
});

// Double-click empty space (not a decal) to open the file browser
canvas.addEventListener('dblclick', (e) => {
  if (placingTexture || pickDecal(e)) return;
  fileInput.click();
});

// ═══════════════════════════════════════════════
// LAYERS PANEL
// ═══════════════════════════════════════════════
const layersList = document.getElementById('layers-list');
const layersEmpty = document.getElementById('layers-empty');
let dragSrcDecal = null;

function refreshLayersPanel() {
  layersList.innerHTML = '';
  // Sort decals by layer descending (highest on top, like Photoshop)
  const sorted = [...decals].sort((a, b) => (b.layer || 0) - (a.layer || 0));
  layersEmpty.style.display = decals.length === 0 ? '' : 'none';

  sorted.forEach((decal, idx) => {
    const item = document.createElement('div');
    item.className = 'layer-item' + (decal === selectedDecal ? ' selected' : '');
    item.draggable = true;
    item.dataset.idx = idx;

    // Thumbnail (mirrors the decal's flips)
    const thumb = document.createElement('img');
    thumb.className = 'layer-thumb';
    thumb.src = decal.thumbnail || '';
    thumb.draggable = false;
    thumb.style.transform = `scale(${decal.flipH ? -1 : 1}, ${decal.flipV ? -1 : 1})`;
    item.appendChild(thumb);

    // Name
    const name = document.createElement('span');
    name.className = 'layer-name';
    name.textContent = 'Decal ' + decal.id;
    item.appendChild(name);

    // Eye toggle
    const eye = document.createElement('button');
    eye.className = 'layer-eye' + (decal.visible === false ? ' hidden-decal' : '');
    eye.textContent = decal.visible === false ? '◌' : '◉';
    eye.title = decal.visible === false ? 'Show' : 'Hide';
    eye.addEventListener('click', (e) => {
      e.stopPropagation();
      decal.visible = !decal.visible;
      decal.mesh.visible = decal.visible;
      if (decal === selectedDecal) updateSelectionOutline();
      refreshLayersPanel();
    });
    item.appendChild(eye);

    // Click to select
    item.addEventListener('click', () => {
      selectDecal(decal);
      refreshLayersPanel();
      showStatus(`Decal ${decal.id} selected` + (decal.visible === false ? ' (hidden)' : ''));
    });

    // Drag to reorder
    item.addEventListener('dragstart', (e) => {
      dragSrcDecal = decal;
      item.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(decal.id));
    });
    item.addEventListener('dragend', () => {
      item.classList.remove('dragging');
      dragSrcDecal = null;
      layersList.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
    });
    item.addEventListener('dragover', (e) => {
      if (!dragSrcDecal) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      layersList.querySelectorAll('.drag-over').forEach(el => el.classList.remove('drag-over'));
      if (dragSrcDecal !== decal) item.classList.add('drag-over');
    });
    item.addEventListener('dragleave', () => {
      item.classList.remove('drag-over');
    });
    item.addEventListener('drop', (e) => {
      if (!dragSrcDecal) return;
      e.preventDefault();
      item.classList.remove('drag-over');
      if (dragSrcDecal === decal) return;
      // Move dragged decal to the dropped position in sorted order
      const order = [...decals].sort((a, b) => (b.layer || 0) - (a.layer || 0));
      order.splice(order.indexOf(dragSrcDecal), 1);
      order.splice(order.indexOf(decal), 0, dragSrcDecal);
      setLayersFromOrder(order);
      refreshLayersPanel();
    });

    layersList.appendChild(item);
  });
}

// ═══════════════════════════════════════════════
// EXPORT PNGs
// ═══════════════════════════════════════════════
function dataURLtoBlob(dataURL) {
  const parts = dataURL.split(',');
  const mime = parts[0].match(/:(.*?);/)[1];
  const bin = atob(parts[1]);
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return new Blob([arr], { type: mime });
}

function makeOrthoCamera(bbox, viewDir, up) {
  const size = bbox.getSize(new THREE.Vector3());
  const center = bbox.getCenter(new THREE.Vector3());

  const absDir = new THREE.Vector3(Math.abs(viewDir.x), Math.abs(viewDir.y), Math.abs(viewDir.z));
  let w, h;
  if (absDir.x > 0.5) { w = size.z; h = size.y; }
  else if (absDir.y > 0.5) { w = size.x; h = size.z; }
  else { w = size.x; h = size.y; }

  const pad = 1.1;
  w *= pad; h *= pad;

  const cam = new THREE.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 0.001, 10);
  const maxDim = Math.max(size.x, size.y, size.z);
  cam.position.copy(center).addScaledVector(viewDir, maxDim * 2);
  cam.up.copy(up);
  cam.lookAt(center);
  cam.updateProjectionMatrix();
  return { cam, w, h };
}

function fitRendererToAspect(offscreen, w, h, maxDim) {
  const aspect = w / h;
  let rw, rh;
  if (aspect >= 1) { rw = maxDim; rh = Math.round(maxDim / aspect); }
  else { rh = maxDim; rw = Math.round(maxDim * aspect); }
  offscreen.setSize(Math.max(rw, 1), Math.max(rh, 1));
}

let exporting = false;
const exportBtn = document.getElementById('btn-export');

async function exportPNGs() {
  if (exporting) return;
  if (controllerMeshes.length === 0) {
    showStatus('No model loaded', { error: true });
    return;
  }
  exporting = true;
  exportBtn.disabled = true;
  showStatus('Exporting ZIP…', { sticky: true });
  await nextPaint(); // let the message show before the heavy rendering starts

  const zip = new JSZip();
  const imgFolder = zip.folder('controller-export');

  // 1. Viewport screenshot (without the selection outline)
  const outlineWas = selectionOutline.visible;
  selectionOutline.visible = false;
  renderer.render(scene, camera);
  imgFolder.file('controller-viewport.png', dataURLtoBlob(renderer.domElement.toDataURL('image/png')));

  // Offscreen renderer for isolated renders
  const offscreen = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: true });
  offscreen.toneMapping = renderer.toneMapping;
  offscreen.toneMappingExposure = renderer.toneMappingExposure;

  function addRender(cam, filename) {
    offscreen.render(scene, cam);
    imgFolder.file(filename, dataURLtoBlob(offscreen.domElement.toDataURL('image/png')));
  }

  // Save visibility state
  const savedVisibility = new Map();
  controllerMeshes.forEach(m => { savedVisibility.set(m, m.visible); });
  decals.forEach(d => { savedVisibility.set(d.mesh, d.mesh.visible); });
  const savedBackground = scene.background;
  const savedAmbientIntensity = ambientLight.intensity;
  const savedDirIntensity = dirLight.intensity;
  const savedDirPos = dirLight.position.clone();

  function hideAll() {
    controllerMeshes.forEach(m => { m.visible = false; });
    decals.forEach(d => { d.mesh.visible = false; });
    scene.background = null;
  }

  function restoreAll() {
    savedVisibility.forEach((vis, obj) => { obj.visible = vis; });
    scene.background = savedBackground;
    ambientLight.intensity = savedAmbientIntensity;
    dirLight.intensity = savedDirIntensity;
    dirLight.position.copy(savedDirPos);
  }

  function showSectionMeshes(sectionMeshes) {
    sectionMeshes.forEach(m => { m.visible = true; });
    decals.forEach(d => {
      if (savedVisibility.get(d.mesh) && sectionMeshes.includes(d.hit.object)) {
        d.mesh.visible = true;
      }
    });
  }

  // Use flat, even lighting for isolated section renders so colors are accurate
  function setFlatLighting() {
    ambientLight.intensity = 1.8;
    dirLight.intensity = 0.3;
  }

  const sectionOrthoViews = [
    { suffix: 'front',  dir: new THREE.Vector3(0, 0, 1),  up: new THREE.Vector3(0, 1, 0) },
    { suffix: 'back',   dir: new THREE.Vector3(0, 0, -1), up: new THREE.Vector3(0, 1, 0) },
    { suffix: 'top',    dir: new THREE.Vector3(0, 1, 0),  up: new THREE.Vector3(0, 0, -1) },
    { suffix: 'bottom', dir: new THREE.Vector3(0, -1, 0), up: new THREE.Vector3(0, 0, 1) },
    { suffix: 'left',   dir: new THREE.Vector3(-1, 0, 0), up: new THREE.Vector3(0, 1, 0) },
    { suffix: 'right',  dir: new THREE.Vector3(1, 0, 0),  up: new THREE.Vector3(0, 1, 0) },
  ];

  try {
    const sections = Object.entries(sectionMap).filter(([, mat]) => matMeshMap[mat]?.length);
    let n = 0;
    for (const [label, matName] of sections) {
      showStatus(`Exporting ${label} (${++n}/${sections.length})…`, { sticky: true });
      await nextPaint();
      const sectionMeshes = matMeshMap[matName];
      hideAll();
      setFlatLighting();
      showSectionMeshes(sectionMeshes);

      const bbox = new THREE.Box3();
      sectionMeshes.forEach(m => bbox.expandByObject(m));
      const safeName = label.toLowerCase().replace(/\s+/g, '-');

      for (const view of sectionOrthoViews) {
        const { cam, w, h } = makeOrthoCamera(bbox, view.dir, view.up);
        fitRendererToAspect(offscreen, w, h, 1024);
        addRender(cam, `sections/${safeName}-${view.suffix}.png`);
      }
      restoreAll(); // keep the live view intact between frames
    }

    // ── Full controller orthographic views (6 directions) ──
    showStatus('Exporting full views…', { sticky: true });
    await nextPaint();
    scene.background = null;
    setFlatLighting();
    const fullBbox = new THREE.Box3();
    controllerMeshes.forEach(m => { if (m.visible) fullBbox.expandByObject(m); });
    for (const view of sectionOrthoViews) {
      const { cam, w, h } = makeOrthoCamera(fullBbox, view.dir, view.up);
      fitRendererToAspect(offscreen, w, h, 1024);
      addRender(cam, `ortho/controller-${view.suffix}.png`);
    }
    restoreAll();

    showStatus('Compressing ZIP…', { sticky: true });
    const blob = await zip.generateAsync({ type: 'blob' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'controller-export.zip';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    clearSticky();
    showStatus('Export complete — ZIP downloaded');
  } catch (err) {
    console.error(err);
    clearSticky();
    showStatus('Export failed: ' + err.message, { error: true });
  } finally {
    restoreAll();
    selectionOutline.visible = outlineWas;
    // dispose() alone keeps the WebGL context alive; browsers allow ~16, and
    // when the limit is hit the oldest (the main view) is the one dropped.
    offscreen.dispose();
    offscreen.forceContextLoss();
    exporting = false;
    exportBtn.disabled = false;
  }
}

exportBtn.addEventListener('click', exportPNGs);

// Startup finished: hide the loading notice (see the inline script in index.html).
window.__ricerReady = true;
document.getElementById('boot')?.remove();
