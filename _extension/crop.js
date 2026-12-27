// RefApp — кадрирование снимка всей страницы.
// Открывается после съёмки всей страницы: показывает готовый PNG из inbox,
// позволяет выделить фрагмент пунктирной рамкой (углы, стороны, перемещение)
// и сохранить его в inbox как новый PNG + JSON (тип fullpage_crop).

const params = new URLSearchParams(location.search);
const MAX_ZOOM = 12;
const ZOOM_STEP = 1.25;

const els = {
  fileName: document.getElementById('file-name'),
  zoomOut: document.getElementById('zoom-out'),
  zoomFit: document.getElementById('zoom-fit'),
  zoomIn: document.getElementById('zoom-in'),
  resetSel: document.getElementById('reset-sel'),
  keepFull: document.getElementById('keep-full'),
  saveCrop: document.getElementById('save-crop'),
  workspace: document.getElementById('workspace'),
  stage: document.getElementById('stage'),
  shot: document.getElementById('shot'),
  sel: document.getElementById('selection'),
  shadeTop: document.getElementById('shade-top'),
  shadeBottom: document.getElementById('shade-bottom'),
  shadeLeft: document.getElementById('shade-left'),
  shadeRight: document.getElementById('shade-right'),
  selSize: document.getElementById('sel-size'),
  state: document.getElementById('state'),
  stateText: document.getElementById('state-text'),
  stateBtn: document.getElementById('state-btn'),
  toast: document.getElementById('toast'),
};

const state = {
  fileName: '',
  rootHandle: null,
  dirHandle: null,
  meta: null,
  natW: 0,
  natH: 0,
  sel: { x: 0, y: 0, w: 0, h: 0 }, // координаты в пикселях исходного снимка
  fitScale: 1,
  scale: 1,
  zoom: 1,
  loaded: false,
  url: '',
};

let drag = null;
let toastTimer = null;
let closing = false;

/* --------------------------------- утилиты -------------------------------- */

function clamp(value, lo, hi) {
  return Math.max(lo, Math.min(hi, value));
}

function showToast(message, kind) {
  els.toast.textContent = message;
  els.toast.className = 'toast' + (kind ? ' ' + kind : '');
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 3600);
}

function showState(text, buttonLabel, onClick) {
  els.stateText.textContent = text;
  if (buttonLabel && typeof onClick === 'function') {
    els.stateBtn.textContent = buttonLabel;
    els.stateBtn.hidden = false;
    els.stateBtn.onclick = onClick;
  } else {
    els.stateBtn.hidden = true;
    els.stateBtn.onclick = null;
  }
  els.state.hidden = false;
  els.workspace.hidden = true;
}

function hideState() {
  els.state.hidden = true;
  els.stateBtn.hidden = true;
  els.stateBtn.onclick = null;
}

function openOptions() {
  try {
    if (window.chrome && chrome.runtime && typeof chrome.runtime.openOptionsPage === 'function') {
      chrome.runtime.openOptionsPage();
    }
  } catch (_) {
    /* ignore */
  }
}

function closeTab() {
  try {
    window.close();
  } catch (_) {
    /* ignore */
  }
  try {
    if (window.chrome && chrome.tabs && typeof chrome.tabs.getCurrent === 'function') {
      chrome.tabs.getCurrent((tab) => {
        if (tab && typeof tab.id === 'number') {
          try {
            chrome.tabs.remove(tab.id);
          } catch (_) {
            /* ignore */
          }
        }
      });
    }
  } catch (_) {
    /* ignore */
  }
}

/* ------------------------------ доступ к папке ----------------------------- */

async function start() {
  showState('Загрузка снимка…');

  let root = null;
  try {
    root = await getRootDir();
  } catch (_) {
    root = null;
  }
  if (!root) {
    showState(
      'Папка проекта не выбрана. Открой настройки RefApp и выбери папку проекта.',
      'Открыть настройки',
      openOptions
    );
    return;
  }
  state.rootHandle = root;

  let perm = 'prompt';
  try {
    perm = await root.queryPermission({ mode: 'readwrite' });
  } catch (_) {
    perm = 'prompt';
  }
  if (perm !== 'granted') {
    if (perm === 'prompt') {
      showState(
        'Нужно подтвердить доступ к папке «' + root.name + '», чтобы открыть снимок и сохранить фрагмент.',
        'Подтвердить доступ',
        confirmAccess
      );
    } else {
      showState(
        'Нет доступа к папке «' + root.name + '». Выбери папку заново в настройках RefApp.',
        'Открыть настройки',
        openOptions
      );
    }
    return;
  }

  try {
    await loadShot(root);
  } catch (error) {
    console.error('Не удалось открыть снимок:', error);
    showState((error && error.message) || String(error));
  }
}

async function confirmAccess() {
  const root = state.rootHandle;
  if (!root) {
    await start();
    return;
  }
  try {
    const result = await root.requestPermission({ mode: 'readwrite' });
    if (result === 'granted') {
      await start();
      return;
    }
  } catch (error) {
    console.error('Не удалось подтвердить доступ:', error);
  }
  showState(
    'Доступ к папке не предоставлен. Без него нельзя открыть снимок и сохранить фрагмент.',
    'Открыть настройки',
    openOptions
  );
}

async function loadShot(root) {
  const inbox =
    root.name && root.name.toLowerCase() === 'inbox' ? root : await root.getDirectoryHandle('inbox');
  state.dirHandle = inbox;

  let fileHandle = null;
  try {
    fileHandle = await inbox.getFileHandle(state.fileName);
  } catch (_) {
    fileHandle = null;
  }
  if (!fileHandle) {
    throw new Error(
      'Снимок «' + state.fileName + '» не найден в папке inbox — возможно, он уже удалён или переименован.'
    );
  }
  const file = await fileHandle.getFile();

  state.meta = null;
  try {
    const jsonName = state.fileName.replace(/\.[^.]+$/, '.json');
    const jsonHandle = await inbox.getFileHandle(jsonName);
    const parsed = JSON.parse(await (await jsonHandle.getFile()).text());
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) state.meta = parsed;
  } catch (_) {
    state.meta = null;
  }

  if (state.url) {
    try {
      URL.revokeObjectURL(state.url);
    } catch (_) {
      /* ignore */
    }
  }
  state.url = URL.createObjectURL(file);

  await new Promise((resolve, reject) => {
    const img = els.shot;
    img.onload = () => {
      img.onload = null;
      img.onerror = null;
      resolve();
    };
    img.onerror = () => {
      img.onload = null;
      img.onerror = null;
      reject(new Error('Не удалось открыть изображение снимка «' + state.fileName + '».'));
    };
    img.src = state.url;
  });

  state.natW = els.shot.naturalWidth || 0;
  state.natH = els.shot.naturalHeight || 0;
  if (!state.natW || !state.natH) {
    throw new Error('Файл снимка не похож на изображение или повреждён.');
  }

  state.sel = { x: 0, y: 0, w: state.natW, h: state.natH };
  state.zoom = 1;
  state.loaded = true;

  hideState();
  els.workspace.hidden = false;
  layout();
}

/* -------------------------------- раскладка ------------------------------- */

function layout() {
  if (!state.loaded) return;
  const ws = els.workspace;
  // 56 = отступы .workspace (28 × 2), чтобы ручки у краёв не обрезались.
  const availW = Math.max(120, ws.clientWidth - 56);
  const availH = Math.max(120, ws.clientHeight - 56);
  const fit = Math.min(availW / state.natW, availH / state.natH);
  state.fitScale = fit > 0 ? fit : 1;
  state.scale = state.fitScale * state.zoom;

  const dispW = Math.max(1, state.natW * state.scale);
  const dispH = Math.max(1, state.natH * state.scale);
  els.stage.style.width = dispW + 'px';
  els.stage.style.height = dispH + 'px';
  els.shot.style.width = dispW + 'px';
  els.shot.style.height = dispH + 'px';

  els.zoomOut.disabled = state.zoom <= 1.001;
  els.zoomFit.disabled = state.zoom <= 1.001;
  els.zoomIn.disabled = state.zoom >= MAX_ZOOM - 0.001;

  renderSelection();
}

function setZoom(value) {
  state.zoom = clamp(value, 1, MAX_ZOOM);
  layout();
}

function setRect(el, left, top, width, height) {
  el.style.left = left + 'px';
  el.style.top = top + 'px';
  el.style.width = Math.max(0, width) + 'px';
  el.style.height = Math.max(0, height) + 'px';
}

function renderSelection() {
  if (!state.loaded) return;
  const s = state.scale;
  const imgW = state.natW * s;
  const imgH = state.natH * s;
  const x = state.sel.x * s;
  const y = state.sel.y * s;
  const w = state.sel.w * s;
  const h = state.sel.h * s;

  setRect(els.sel, x, y, w, h);
  setRect(els.shadeTop, 0, 0, imgW, y);
  setRect(els.shadeBottom, 0, y + h, imgW, Math.max(0, imgH - (y + h)));
  setRect(els.shadeLeft, 0, y, x, h);
  setRect(els.shadeRight, x + w, y, Math.max(0, imgW - (x + w)), h);

  els.selSize.textContent = Math.round(state.sel.w) + ' × ' + Math.round(state.sel.h) + ' px';
}

/* ----------------------------- перетаскивание ------------------------------ */

function pointerToImage(clientX, clientY) {
  const rect = els.shot.getBoundingClientRect();
  return {
    x: (clientX - rect.left) / state.scale,
    y: (clientY - rect.top) / state.scale,
  };
}

function onSelPointerDown(event) {
  if (event.button !== 0 || drag || !state.loaded) return;
  if (event.target instanceof Element && event.target.closest('.handle')) return;
  event.preventDefault();
  drag = {
    mode: 'move',
    pointerId: event.pointerId,
    startSel: { x: state.sel.x, y: state.sel.y, w: state.sel.w, h: state.sel.h },
    startPx: pointerToImage(event.clientX, event.clientY),
  };
  els.sel.classList.add('dragging');
  try {
    els.sel.setPointerCapture(event.pointerId);
  } catch (_) {
    /* синтетические события и некоторые указатели могут не поддерживать захват */
  }
}

function onHandlePointerDown(event) {
  if (event.button !== 0 || drag || !state.loaded) return;
  event.preventDefault();
  event.stopPropagation();
  const handle = event.currentTarget;
  drag = {
    mode: 'resize',
    handle: handle.dataset.handle || '',
    pointerId: event.pointerId,
    startSel: { x: state.sel.x, y: state.sel.y, w: state.sel.w, h: state.sel.h },
    startPx: pointerToImage(event.clientX, event.clientY),
  };
  try {
    handle.setPointerCapture(event.pointerId);
  } catch (_) {
    /* ignore */
  }
}

function onDragMove(event) {
  if (!drag || event.pointerId !== drag.pointerId) return;
  event.preventDefault();

  const p = pointerToImage(event.clientX, event.clientY);
  const dx = p.x - drag.startPx.x;
  const dy = p.y - drag.startPx.y;
  const start = drag.startSel;
  const W = state.natW;
  const H = state.natH;
  const minSize = Math.max(2, 10 / state.scale); // не меньше ~10 экранных пикселей

  if (drag.mode === 'move') {
    state.sel.x = clamp(start.x + dx, 0, Math.max(0, W - start.w));
    state.sel.y = clamp(start.y + dy, 0, Math.max(0, H - start.h));
    state.sel.w = start.w;
    state.sel.h = start.h;
    renderSelection();
    return;
  }

  const h = drag.handle;
  let left = start.x;
  let top = start.y;
  let right = start.x + start.w;
  let bottom = start.y + start.h;

  if (h.includes('w')) left = clamp(start.x + dx, 0, right - minSize);
  if (h.includes('e')) right = clamp(start.x + start.w + dx, left + minSize, W);
  if (h.includes('n')) top = clamp(start.y + dy, 0, bottom - minSize);
  if (h.includes('s')) bottom = clamp(start.y + start.h + dy, top + minSize, H);

  state.sel.x = left;
  state.sel.y = top;
  state.sel.w = right - left;
  state.sel.h = bottom - top;
  renderSelection();
}

function onDragEnd(event) {
  if (!drag || event.pointerId !== drag.pointerId) return;
  drag = null;
  els.sel.classList.remove('dragging');
}

/* ------------------------------- сохранение ------------------------------- */

function isFullSelection() {
  const s = state.sel;
  return s.x <= 0.5 && s.y <= 0.5 && s.x + s.w >= state.natW - 0.5 && s.y + s.h >= state.natH - 0.5;
}

function makeCropBlob(sx, sy, sw, sh) {
  return new Promise((resolve, reject) => {
    const canvas = document.createElement('canvas');
    canvas.width = sw;
    canvas.height = sh;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      reject(new Error('не удалось создать холст для обрезки'));
      return;
    }
    ctx.drawImage(els.shot, sx, sy, sw, sh, 0, 0, sw, sh);
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error('не удалось подготовить PNG'));
    }, 'image/png');
  });
}

async function uniqueName(dir, base, ext) {
  for (let i = 1; i <= 99; i += 1) {
    const name = i === 1 ? base + ext : base + '-' + i + ext;
    try {
      await dir.getFileHandle(name);
    } catch (error) {
      if (error && error.name === 'NotFoundError') return name;
      throw error;
    }
  }
  throw new Error('не удалось подобрать свободное имя файла в inbox');
}

async function writeToDir(dir, name, data) {
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(data);
  } finally {
    await writable.close();
  }
}

function buildCropMeta(sx, sy, sw, sh, bytes, cropName) {
  const source = state.meta && typeof state.meta === 'object' ? state.meta : {};
  const meta = Object.assign({}, source);
  meta.capturedAt = typeof source.capturedAt === 'string' && source.capturedAt ? source.capturedAt : new Date().toISOString();
  meta.type = 'fullpage_crop';
  meta.site = typeof source.site === 'string' ? source.site : '';
  meta.url = typeof source.url === 'string' ? source.url : '';
  meta.title = typeof source.title === 'string' ? source.title : '';
  meta.crop = {
    x: sx,
    y: sy,
    width: sw,
    height: sh,
    source: state.fileName,
    sourceWidth: state.natW,
    sourceHeight: state.natH,
  };
  meta.image = { file: cropName, width: sw, height: sh, bytes };
  meta.clipped = false;
  if (source.note) meta.note = source.note;
  else delete meta.note;
  return meta;
}

// Показываем сообщение об успехе и закрываем вкладку кадрирования.
function finishAndClose(message) {
  closing = true;
  els.saveCrop.disabled = true;
  showToast(message, 'ok');
  setTimeout(() => {
    closeTab();
    // Если вкладка почему-то не закрылась (например, страница открыта вручную),
    // возвращаем кнопку, чтобы можно было продолжить работу.
    setTimeout(() => {
      closing = false;
      if (!state.loaded) return;
      els.saveCrop.disabled = false;
      els.saveCrop.textContent = 'Сохранить фрагмент';
    }, 700);
  }, 700);
}

async function saveCrop() {
  if (!state.loaded || !state.dirHandle || drag || closing) return;

  if (isFullSelection()) {
    finishAndClose('Выделена вся страница — полный снимок уже сохранён в inbox');
    return;
  }

  const sx = clamp(Math.round(state.sel.x), 0, state.natW - 1);
  const sy = clamp(Math.round(state.sel.y), 0, state.natH - 1);
  const ex = clamp(Math.round(state.sel.x + state.sel.w), sx + 1, state.natW);
  const ey = clamp(Math.round(state.sel.y + state.sel.h), sy + 1, state.natH);
  const sw = ex - sx;
  const sh = ey - sy;
  if (sw < 2 || sh < 2) {
    showToast('Слишком маленькая область — расширь рамку', 'error');
    return;
  }

  els.saveCrop.disabled = true;
  els.saveCrop.textContent = 'Сохранение';

  try {
    const root = state.rootHandle;
    let perm = 'prompt';
    try {
      perm = await root.queryPermission({ mode: 'readwrite' });
    } catch (_) {
      perm = 'prompt';
    }
    if (perm === 'prompt' && root && typeof root.requestPermission === 'function') {
      try {
        perm = await root.requestPermission({ mode: 'readwrite' });
      } catch (_) {
        perm = 'denied';
      }
    }
    if (perm !== 'granted') {
      throw new Error('нет разрешения на запись в папку — подтверди доступ в настройках RefApp');
    }

    const blob = await makeCropBlob(sx, sy, sw, sh);
    const base = state.fileName.replace(/\.[^.]+$/, '');
    const cropName = await uniqueName(state.dirHandle, base + '_crop', '.png');
    const jsonName = cropName.replace(/\.png$/i, '.json');
    const meta = buildCropMeta(sx, sy, sw, sh, blob.size, cropName);

    await writeToDir(state.dirHandle, cropName, blob);
    await writeToDir(state.dirHandle, jsonName, new Blob([JSON.stringify(meta, null, 2)], { type: 'application/json' }));

    finishAndClose('Фрагмент ' + sw + '×' + sh + ' сохранён: inbox/' + cropName);
  } catch (error) {
    console.error('Не удалось сохранить фрагмент:', error);
    showToast('Не удалось сохранить фрагмент: ' + ((error && error.message) || error), 'error');
  } finally {
    if (!closing) {
      els.saveCrop.disabled = false;
      els.saveCrop.textContent = 'Сохранить фрагмент';
    }
  }
}

/* --------------------------------- запуск --------------------------------- */

function init() {
  state.fileName = params.get('file') || '';
  if (!state.fileName) {
    showState('Не указан файл снимка. Открой кадрирование кнопкой «Снять всю страницу» ещё раз.');
    return;
  }
  els.fileName.textContent = state.fileName;
  document.title = 'Кадрирование — ' + state.fileName;

  els.zoomIn.addEventListener('click', () => setZoom(state.zoom * ZOOM_STEP));
  els.zoomOut.addEventListener('click', () => setZoom(state.zoom / ZOOM_STEP));
  els.zoomFit.addEventListener('click', () => setZoom(1));

  els.resetSel.addEventListener('click', () => {
    if (!state.loaded) return;
    state.sel = { x: 0, y: 0, w: state.natW, h: state.natH };
    renderSelection();
  });

  els.saveCrop.addEventListener('click', saveCrop);
  els.keepFull.addEventListener('click', closeTab);

  window.addEventListener('resize', layout);
  window.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeTab();
  });
  els.workspace.addEventListener(
    'wheel',
    (event) => {
      if (!event.ctrlKey || !state.loaded) return;
      event.preventDefault();
      setZoom(state.zoom * (event.deltaY < 0 ? 1.15 : 1 / 1.15));
    },
    { passive: false }
  );

  els.sel.addEventListener('pointerdown', onSelPointerDown);
  els.sel.addEventListener('pointermove', onDragMove);
  els.sel.addEventListener('pointerup', onDragEnd);
  els.sel.addEventListener('pointercancel', onDragEnd);
  for (const handle of els.sel.querySelectorAll('.handle')) {
    handle.addEventListener('pointerdown', onHandlePointerDown);
    handle.addEventListener('pointermove', onDragMove);
    handle.addEventListener('pointerup', onDragEnd);
    handle.addEventListener('pointercancel', onDragEnd);
  }

  start();
}

init();
