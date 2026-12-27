// RefApp — фоновая логика (MV3 service worker).
// Принимает команды от popup или content-скрипта, снимает вкладку,
// при необходимости обрезает нужный элемент и сохраняет PNG + JSON
// в <выбранная папка>/inbox.

importScripts('storage.js');

const PNG_TYPE = 'image/png';
let badgeTimer = null;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function setBadge(text, color) {
  try {
    chrome.action.setBadgeBackgroundColor({ color }).catch(() => {});
    chrome.action.setBadgeText({ text }).catch(() => {});
    if (badgeTimer) clearTimeout(badgeTimer);
    if (text) {
      badgeTimer = setTimeout(() => {
        chrome.action.setBadgeText({ text: '' }).catch(() => {});
      }, 5000);
    }
  } catch (_) {
    /* ignore */
  }
}

async function setStatus(message, kind = 'info') {
  try {
    await chrome.storage.local.set({ lastStatus: { message, kind, at: Date.now() } });
  } catch (_) {
    /* ignore */
  }
}

async function getActiveTab() {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (!tab || typeof tab.id !== 'number') throw new Error('Не найдена активная вкладка');
  return tab;
}

function isRestrictedUrl(url) {
  if (!url) return false;
  return (
    /^(chrome|edge|about|brave|opera|vivaldi|view-source|devtools|chrome-extension|chrome-search):/i.test(url) ||
    /^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/i.test(url)
  );
}

function siteOf(url) {
  try {
    return new URL(url).hostname;
  } catch (_) {
    return '';
  }
}

async function requireRootAccess() {
  const root = await getRootDir();
  let state = 'missing';
  if (root) {
    try {
      state = await root.queryPermission({ mode: 'readwrite' });
    } catch (_) {
      state = 'error';
    }
  }
  if (state === 'granted') return root;

  chrome.runtime.openOptionsPage().catch(() => {});
  const error = new Error(
    !root
      ? 'Папка не выбрана. В открывшихся настройках выберите папку проекта.'
      : `Нужно подтвердить доступ к папке «${root.name}». В открывшихся настройках нажмите «Подтвердить доступ».`
  );
  error.code = 'need-folder';
  throw error;
}

/* ----------------------------- Имена и запись ----------------------------- */

function pad2(n) {
  return String(n).padStart(2, '0');
}

function localStamp(date = new Date()) {
  return (
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}` +
    `-${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
  );
}

function hostSlug(url) {
  let host = '';
  try {
    host = new URL(url).hostname;
  } catch (_) {
    /* ignore */
  }
  host = host.replace(/^www\./i, '').toLowerCase();
  const ascii = host
    .replace(/[^a-z0-9.-]+/g, '-')
    .replace(/\.+/g, '-')
    .replace(/^-+|-+$/g, '');
  return (ascii || 'page').slice(0, 40);
}

async function uniqueFileName(inbox, base) {
  for (let i = 1; i <= 99; i++) {
    const name = i === 1 ? `${base}.png` : `${base}-${i}.png`;
    try {
      await inbox.getFileHandle(name);
    } catch (e) {
      if (e && e.name === 'NotFoundError') return name;
      throw e;
    }
  }
  throw new Error('Не удалось подобрать свободное имя файла в inbox');
}

async function writeFile(dir, name, data) {
  const fileHandle = await dir.getFileHandle(name, { create: true });
  const writable = await fileHandle.createWritable();
  try {
    await writable.write(data);
  } finally {
    await writable.close();
  }
}

async function saveToInbox(root, pngBlob, meta, kind) {
  const inbox = await ensureInbox(root);
  const base = `${localStamp()}_${hostSlug(meta.url)}_${kind}`;
  const pngName = await uniqueFileName(inbox, base);
  const jsonName = pngName.replace(/\.png$/i, '.json');
  meta.image.file = pngName;
  meta.image.bytes = pngBlob.size;
  await writeFile(inbox, pngName, pngBlob);
  await writeFile(inbox, jsonName, JSON.stringify(meta, null, 2));
  return { file: pngName, metaFile: jsonName };
}

/* --------------------------- Снимок всей страницы --------------------------- */

const FULLPAGE_MAX_SIDE = 20000;
const FULLPAGE_MAX_AREA = 100000000;
const FULLPAGE_MAX_TILES = 90;

// Для автонарезки длинной страницы лимиты выше: снимок 20 000 px и больше
// должен помещаться в один холст (Chrome позволяет до 32 767 px по стороне).
const SLICED_MAX_SIDE = 30000;
const SLICED_MAX_AREA = 160000000;
const SLICED_MAX_TILES = 160;

// Параметры автонарезки (в CSS-пикселях страницы).
const SLICE_GAP_MIN_CSS = 16; // минимальная высота пустой однотонной полосы-разделителя
const SLICE_GAP_MAX_CSS = 240; // более высокую однотонную область считаем блоком, а не зазором
const SLICE_PART_MIN_CSS = 80; // минимальная высота куска
const SLICE_PART_MAX_CSS = 1500; // максимальная высота куска без естественных разделителей

// Позиции прокрутки по одной оси: шаг в размер окна, последний кадр прижат к краю.
function axisStops(total, view) {
  if (!(view > 0) || total <= view) return [0];
  const stops = [];
  let p = 0;
  while (p < total - view) {
    stops.push(p);
    p += view;
  }
  stops.push(total - view);
  return stops;
}

function injectCall(tabId, fn, args) {
  return chrome.scripting
    .executeScript({ target: { tabId }, func: fn, args: args || [] })
    .then((results) => (results && results[0] ? results[0].result : undefined));
}

// Границы нарезки длинного снимка (в пикселях итогового изображения):
// сначала ищем однотонные горизонтальные полосы без контента — естественные разделители,
// а участки длиннее SLICE_PART_MAX_CSS делим на примерно равные части.
function computeSplitCuts(canvas, ctx, scaleY) {
  const width = canvas.width;
  const height = canvas.height;
  const minGap = Math.max(6, Math.round(SLICE_GAP_MIN_CSS * scaleY));
  const maxGap = Math.max(minGap * 2, Math.round(SLICE_GAP_MAX_CSS * scaleY));
  const minPart = Math.max(24, Math.round(SLICE_PART_MIN_CSS * scaleY));
  const maxPart = Math.max(minPart * 2, Math.round(SLICE_PART_MAX_CSS * scaleY));
  const tolerance = 8;

  const candidates = [];
  let runStart = -1;
  let runColor = null;

  const closeRun = (endY) => {
    if (runStart >= 0) {
      const len = endY - runStart;
      if (len >= minGap && len <= maxGap && runStart > 0 && endY < height) {
        candidates.push(runStart + Math.floor(len / 2));
      }
    }
    runStart = -1;
    runColor = null;
  };

  const bandH = 256;
  const stepX = width > 900 ? 2 : 1;
  for (let bandY = 0; bandY < height; bandY += bandH) {
    const rows = Math.min(bandH, height - bandY);
    const data = ctx.getImageData(0, bandY, width, rows).data;
    const rowStride = width * 4;
    for (let ry = 0; ry < rows; ry += 1) {
      const y = bandY + ry;
      const base = ry * rowStride;
      let minR = 255;
      let maxR = 0;
      let minG = 255;
      let maxG = 0;
      let minB = 255;
      let maxB = 0;
      for (let x = 0; x < width; x += stepX) {
        const i = base + x * 4;
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        if (g < minG) minG = g;
        if (g > maxG) maxG = g;
        if (b < minB) minB = b;
        if (b > maxB) maxB = b;
      }
      // Последний пиксель строки тоже учитываем.
      const last = base + (width - 1) * 4;
      const lr = data[last];
      const lg = data[last + 1];
      const lb = data[last + 2];
      if (lr < minR) minR = lr;
      if (lr > maxR) maxR = lr;
      if (lg < minG) minG = lg;
      if (lg > maxG) maxG = lg;
      if (lb < minB) minB = lb;
      if (lb > maxB) maxB = lb;

      const blank = maxR - minR <= tolerance && maxG - minG <= tolerance && maxB - minB <= tolerance;
      if (blank) {
        const r0 = data[base];
        const g0 = data[base + 1];
        const b0 = data[base + 2];
        if (runStart < 0) {
          runStart = y;
          runColor = [r0, g0, b0];
        } else if (
          Math.abs(r0 - runColor[0]) > 12 ||
          Math.abs(g0 - runColor[1]) > 12 ||
          Math.abs(b0 - runColor[2]) > 12
        ) {
          closeRun(y);
          runStart = y;
          runColor = [r0, g0, b0];
        }
      } else if (runStart >= 0) {
        closeRun(y);
      }
    }
  }
  closeRun(height);

  // Естественные границы: не ближе minPart к краям и к соседней границе.
  const cuts = [0];
  for (const y of candidates) {
    const prev = cuts[cuts.length - 1];
    if (y - prev < minPart) continue;
    if (height - y < minPart) continue;
    cuts.push(y);
  }
  cuts.push(height);

  // Слишком длинные куски делим на примерно равные части.
  const bounds = [0];
  for (let i = 1; i < cuts.length; i += 1) {
    const a = cuts[i - 1];
    const b = cuts[i];
    const len = b - a;
    if (len > maxPart) {
      const n = Math.ceil(len / maxPart);
      for (let k = 1; k < n; k += 1) {
        const y = a + Math.round((len * k) / n);
        if (y > bounds[bounds.length - 1] && y < height) bounds.push(y);
      }
    }
    if (b > bounds[bounds.length - 1]) bounds.push(b);
  }
  if (bounds[bounds.length - 1] !== height) bounds.push(height);
  return bounds;
}

// Снимает всю страницу со склейкой прокрутки и возвращает готовый холст.
// Страница при этом всегда возвращается в исходное состояние.
async function captureStitchedCanvas(options) {
  const tab = await getActiveTab();
  if (isRestrictedUrl(tab.url)) {
    throw new Error('На этой странице расширение работать не может (служебные страницы Chrome и Chrome Web Store).');
  }
  const root = await requireRootAccess();
  await setStatus(options.statusText || 'Снимаю страницу…', 'info');
  setBadge('…', '#6b7280');

  let injected = false;
  try {
    await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ['fullpage.js'] });
    injected = true;

    const info = await injectCall(tab.id, () => window.__refAppFullPage.prepare());
    if (!info) throw new Error('Не удалось подготовить страницу к съёмке');
    const after = await injectCall(tab.id, () => window.__refAppFullPage.preload());
    const dims = after || info;

    const vw = Math.max(1, Math.round(dims.vw));
    const vh = Math.max(1, Math.round(dims.vh));
    const dpr = Number(dims.dpr) > 0 ? Number(dims.dpr) : 1;
    let pageW = Math.max(1, Math.round(dims.width));
    let pageH = Math.max(1, Math.round(dims.height));

    let maxH = Math.min(
      Math.floor(options.maxSide / dpr),
      Math.floor(options.maxArea / Math.max(1, Math.round(pageW * dpr)))
    );
    maxH = Math.max(vh, maxH);
    let truncated = false;
    if (pageH > maxH) {
      pageH = maxH;
      truncated = true;
    }

    const xs = axisStops(pageW, vw);
    let ys = axisStops(pageH, vh);
    const maxRows = Math.max(1, Math.floor(options.maxTiles / xs.length));
    if (ys.length > maxRows) {
      ys = ys.slice(0, maxRows);
      pageH = Math.min(pageH, ys[ys.length - 1] + vh);
      truncated = true;
    }

    const tiles = [];
    for (const y of ys) for (const x of xs) tiles.push({ x, y });

    let canvas = null;
    let ctx = null;
    let outW = 0;
    let outH = 0;
    let scaleX = dpr;
    let scaleY = dpr;
    let lastCaptureAt = 0;

    const captureTile = async (index) => {
      const wait = 560 - (Date.now() - lastCaptureAt);
      if (wait > 0) await sleep(wait);
      for (let attempt = 0; attempt < 6; attempt++) {
        const current = await chrome.tabs.get(tab.id).catch(() => null);
        if (!current || !current.active) {
          throw new Error('Вкладка переключена или закрыта — съёмка всей страницы прервана.');
        }
        // Прячем fixed-элементы прямо перед кадром (после паузы и прокрутки), чтобы
        // баннеры и шапки не успели появиться снова и не попали в нижние фрагменты.
        if (index > 0) {
          await injectCall(tab.id, () => window.__refAppFullPage.hideFixed());
        }
        lastCaptureAt = Date.now();
        try {
          return await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
        } catch (error) {
          const message = String(error && error.message ? error.message : error);
          if (/MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND|quota/i.test(message) && attempt < 5) {
            await sleep(650);
            continue;
          }
          throw error;
        }
      }
      throw new Error('Chrome не даёт снимать слишком часто — попробуйте ещё раз.');
    };

    for (let i = 0; i < tiles.length; i++) {
      const tile = tiles[i];
      const pos = await injectCall(
        tab.id,
        (x, y) => window.__refAppFullPage.scrollTo(x, y),
        [tile.x, tile.y]
      );
      if (!pos) throw new Error('Не удалось прокрутить страницу для съёмки');

      const dataUrl = await captureTile(i);
      const blob = await (await fetch(dataUrl)).blob();
      const bitmap = await createImageBitmap(blob);
      try {
        if (!canvas) {
          scaleX = bitmap.width / Math.max(1, pos.vw);
          scaleY = bitmap.height / Math.max(1, pos.vh);
          outW = Math.max(1, Math.round(pageW * scaleX));
          outH = Math.max(1, Math.round(pageH * scaleY));
          canvas = new OffscreenCanvas(outW, outH);
          ctx = canvas.getContext('2d');
          if (!ctx) throw new Error('Не удалось создать холст для склейки');
        }
        const dx = Math.round(pos.x * scaleX);
        const dy = Math.round(pos.y * scaleY);
        const sw = Math.min(bitmap.width, outW - dx);
        const sh = Math.min(bitmap.height, outH - dy);
        if (sw > 0 && sh > 0) ctx.drawImage(bitmap, 0, 0, sw, sh, dx, dy, sw, sh);
      } finally {
        bitmap.close();
      }

      setBadge(Math.round(((i + 1) / tiles.length) * 100) + '%', '#6b7280');
    }

    if (!canvas) throw new Error('Не удалось сделать ни одного снимка');

    return {
      tab,
      root,
      dims,
      vw,
      vh,
      dpr,
      pageW,
      pageH,
      xs,
      ys,
      tiles,
      outW,
      outH,
      canvas,
      ctx,
      truncated,
    };
  } finally {
    if (injected) {
      try {
        await injectCall(tab.id, () => window.__refAppFullPage.restore());
      } catch (_) {
        /* вкладка могла закрыться или перейти на другую страницу */
      }
    }
  }
}

async function captureFullPage() {
  const res = await captureStitchedCanvas({
    maxSide: FULLPAGE_MAX_SIDE,
    maxArea: FULLPAGE_MAX_AREA,
    maxTiles: FULLPAGE_MAX_TILES,
    statusText: 'Снимаю всю страницу…',
  });
  const { tab, root, dims, vw, vh, dpr, pageW, pageH, xs, ys, tiles, outW, outH, canvas, truncated } = res;

  const pngBlob = await canvas.convertToBlob({ type: PNG_TYPE });
  const meta = {
    capturedAt: new Date().toISOString(),
    type: 'fullpage',
    site: siteOf(dims.url || tab.url || ''),
    url: dims.url || tab.url || '',
    title: dims.title || tab.title || '',
    viewport: { width: vw, height: vh, dpr },
    scroll: { x: 0, y: 0 },
    page: { width: pageW, height: pageH, tiles: tiles.length, columns: xs.length, rows: ys.length, truncated },
    image: { file: '', width: outW, height: outH },
    clipped: truncated,
  };
  if (truncated) meta.note = 'Страница длиннее предела склейки — сохранена верхняя часть.';

  const saved = await saveToInbox(root, pngBlob, meta, 'fullpage');

  // Открываем редактор: полный снимок уже лежит в inbox, а во вкладке можно
  // выбрать фрагмент пунктирной рамкой и сохранить его отдельным файлом.
  let cropTabOpened = false;
  try {
    const cropUrl = chrome.runtime.getURL('crop.html') + '?file=' + encodeURIComponent(saved.file);
    await chrome.tabs.create({ url: cropUrl });
    cropTabOpened = true;
  } catch (_) {
    /* редактор не открылся — полный снимок уже сохранён */
  }

  const tail = truncated ? ' (страница обрезана по пределу склейки)' : '';
  await setStatus(
    `Сохранено: inbox/${saved.file} — вся страница ${outW}×${outH}${tail}` +
      (cropTabOpened ? '. Открыт редактор для кадрирования.' : ''),
    'ok'
  );
  setBadge('✓', '#16a34a');
  return { ...saved, width: outW, height: outH, tiles: tiles.length, truncated, cropTabOpened };
}

async function uniquePartBase(inbox, base) {
  for (let i = 1; i <= 50; i += 1) {
    const candidate = i === 1 ? base : `${base}-${i}`;
    try {
      await inbox.getFileHandle(`${candidate}-01.png`);
    } catch (error) {
      if (error && error.name === 'NotFoundError') return candidate;
      throw error;
    }
  }
  throw new Error('Не удалось подобрать свободное имя для частей снимка');
}

// Режим «Снять и разрезать»: делает снимок всей страницы, автоматически режет его
// на части (по пустым однотонным полосам, а длинные участки — по 1500 CSS-px)
// и сохраняет каждую часть отдельным PNG + JSON в inbox.
async function captureSlicedPage() {
  const res = await captureStitchedCanvas({
    maxSide: SLICED_MAX_SIDE,
    maxArea: SLICED_MAX_AREA,
    maxTiles: SLICED_MAX_TILES,
    statusText: 'Снимаю страницу и режу на части…',
  });
  const { tab, root, dims, vw, vh, dpr, pageW, pageH, xs, ys, tiles, outW, outH, canvas, ctx, truncated } = res;

  const inbox = await ensureInbox(root);
  const scaleY = outH / Math.max(1, pageH);
  const bounds = computeSplitCuts(canvas, ctx, scaleY);
  const total = bounds.length - 1;

  const stamp = localStamp();
  const base = `${stamp}_${hostSlug(dims.url || tab.url || '')}_part`;
  const baseName = await uniquePartBase(inbox, base);

  const capturedAt = new Date().toISOString();
  const site = siteOf(dims.url || tab.url || '');
  const url = dims.url || tab.url || '';
  const title = dims.title || tab.title || '';
  const files = [];

  for (let i = 0; i < total; i += 1) {
    const y0 = bounds[i];
    const y1 = bounds[i + 1];
    const h = y1 - y0;

    const piece = new OffscreenCanvas(outW, h);
    const pctx = piece.getContext('2d');
    if (!pctx) throw new Error('Не удалось создать холст для части снимка');
    pctx.drawImage(canvas, 0, y0, outW, h, 0, 0, outW, h);
    const partBlob = await piece.convertToBlob({ type: PNG_TYPE });

    const idx = String(i + 1).padStart(2, '0');
    const pngName = `${baseName}-${idx}.png`;
    const jsonName = `${baseName}-${idx}.json`;
    const meta = {
      capturedAt,
      type: 'fullpage_part',
      site,
      url,
      title,
      viewport: { width: vw, height: vh, dpr },
      scroll: { x: 0, y: 0 },
      page: { width: pageW, height: pageH, tiles: tiles.length, columns: xs.length, rows: ys.length, truncated },
      part: {
        index: i + 1,
        total,
        x: 0,
        y: y0,
        width: outW,
        height: h,
        sourceWidth: outW,
        sourceHeight: outH,
      },
      image: { file: pngName, width: outW, height: h, bytes: partBlob.size },
      clipped: truncated,
    };
    if (truncated) meta.note = 'Страница длиннее предела съёмки — сохранена верхняя часть.';

    await writeFile(inbox, pngName, partBlob);
    await writeFile(inbox, jsonName, JSON.stringify(meta, null, 2));
    files.push(pngName);
    setBadge(Math.round(((i + 1) / total) * 100) + '%', '#6b7280');
  }

  const tail = truncated ? ' (страница обрезана по пределу)' : '';
  await setStatus(
    `Сохранено частей: ${total} — inbox/${files[0]}${total > 1 ? ' … ' + files[files.length - 1] : ''}${tail}`,
    'ok'
  );
  setBadge('✓', '#16a34a');
  return { files, parts: total, width: outW, height: outH, truncated };
}

/* ------------------------------ Снимок вкладки ----------------------------- */

async function readPageInfo(tabId) {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId },
    func: () => ({
      url: location.href,
      title: document.title,
      viewport: {
        width: window.innerWidth,
        height: window.innerHeight,
        dpr: window.devicePixelRatio || 1,
      },
      scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
    }),
  });
  if (!result || !result.result) throw new Error('Не удалось прочитать параметры страницы');
  return result.result;
}

async function captureVisibleArea() {
  const tab = await getActiveTab();
  if (isRestrictedUrl(tab.url)) {
    throw new Error('На этой странице расширение работать не может (служебные страницы Chrome и Chrome Web Store).');
  }
  const root = await requireRootAccess();
  const info = await readPageInfo(tab.id);
  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const pngBlob = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(pngBlob);
  try {
    const meta = {
      capturedAt: new Date().toISOString(),
      type: 'viewport',
      site: siteOf(info.url),
      url: info.url,
      title: info.title,
      viewport: info.viewport,
      scroll: info.scroll,
      image: { file: '', width: bitmap.width, height: bitmap.height },
      clipped: false,
    };
    const saved = await saveToInbox(root, pngBlob, meta, 'viewport');
    await setStatus(`Сохранено: inbox/${saved.file}`, 'ok');
    setBadge('✓', '#16a34a');
    return saved;
  } finally {
    bitmap.close();
  }
}

/* --------------------------- Выбор элемента страницы ------------------------ */

async function startElementPick() {
  const tab = await getActiveTab();
  if (isRestrictedUrl(tab.url)) {
    throw new Error('На этой странице расширение работать не может (служебные страницы Chrome и Chrome Web Store).');
  }
  await requireRootAccess();
  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ['picker.js'],
  });
  const result = results && results[0] ? results[0].result : undefined;
  if (result === 'cancelled') {
    await setStatus('Выбор элемента отменён.', 'info');
    setBadge('', '#6b7280');
    return { ok: true, cancelled: true };
  }
  await setStatus('Выбор элемента: кликните по блоку. Колесо/↑↓ — родитель или вложенный блок, Enter — снять, Esc — отмена.', 'info');
  setBadge('…', '#6b7280');
  return { ok: true };
}

async function handleElementPicked(payload, tab) {
  if (!payload || !payload.element || !payload.viewport) {
    throw new Error('Некорректные данные элемента');
  }
  if (!tab) throw new Error('Нет данных активной вкладки');

  const root = await requireRootAccess();
  await sleep(60);

  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const sourceBlob = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(sourceBlob);

  try {
    const { viewport, element } = payload;
    const rect = element.rect;
    const scale = bitmap.width / viewport.width;

    const sx = Math.max(0, Math.round(rect.x * scale));
    const sy = Math.max(0, Math.round(rect.y * scale));
    const sw = Math.min(bitmap.width - sx, Math.round(rect.width * scale));
    const sh = Math.min(bitmap.height - sy, Math.round(rect.height * scale));

    if (sw < 1 || sh < 1) {
      throw new Error('Элемент не попал в кадр — прокрутите страницу и попробуйте снова.');
    }

    const canvas = new OffscreenCanvas(sw, sh);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
    const pngBlob = await canvas.convertToBlob({ type: PNG_TYPE });

    const clipped =
      Boolean(payload.clipped) ||
      rect.height * scale > bitmap.height + 1 ||
      rect.width * scale > bitmap.width + 1;

    const elementMeta = {
      selector: element.selector || '',
      tag: element.tag || '',
      id: element.id || '',
      classes: Array.isArray(element.classes) ? element.classes : [],
      label: element.label || '',
      text: element.text || '',
      rect,
    };
    // Блок style появляется, только если в настройках включено сохранение ключевых стилей
    // (picker.js присылает его вместе с элементом).
    if (element.style && typeof element.style === 'object' && !Array.isArray(element.style)) {
      elementMeta.style = element.style;
    }

    const meta = {
      capturedAt: new Date().toISOString(),
      type: 'element',
      site: siteOf(payload.url),
      url: payload.url,
      title: payload.title || '',
      viewport,
      scroll: payload.scroll || { x: 0, y: 0 },
      element: elementMeta,
      image: { file: '', width: sw, height: sh },
      clipped,
    };

    const saved = await saveToInbox(root, pngBlob, meta, 'element');
    const suffix = clipped ? ' (элемент выше окна — сохранён видимый фрагмент)' : '';
    await setStatus(`Сохранено: inbox/${saved.file}${suffix}`, 'ok');
    setBadge('✓', '#16a34a');
    return saved;
  } finally {
    bitmap.close();
  }
}

/* --------------------------- Выделение области ---------------------------- */

async function startRegionPick() {
  const tab = await getActiveTab();
  if (isRestrictedUrl(tab.url)) {
    throw new Error('На этой странице расширение работать не может (служебные страницы Chrome и Chrome Web Store).');
  }
  await requireRootAccess();
  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ['region.js'],
  });
  const result = results && results[0] ? results[0].result : undefined;
  if (result === 'cancelled') {
    await setStatus('Выделение области отменено.', 'info');
    setBadge('', '#6b7280');
    return { ok: true, cancelled: true };
  }
  await setStatus('Выделение области: зажмите кнопку мыши и протяните рамку. Esc — отмена.', 'info');
  setBadge('…', '#6b7280');
  return { ok: true };
}

async function handleRegionPicked(payload, tab) {
  if (!payload || !payload.rect || !payload.viewport) {
    throw new Error('Некорректные данные области');
  }
  if (!tab) throw new Error('Нет данных активной вкладки');

  const root = await requireRootAccess();
  await sleep(60);

  const dataUrl = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const sourceBlob = await (await fetch(dataUrl)).blob();
  const bitmap = await createImageBitmap(sourceBlob);

  try {
    const { viewport, rect } = payload;
    const scale = bitmap.width / viewport.width;

    const sx = Math.max(0, Math.round(rect.x * scale));
    const sy = Math.max(0, Math.round(rect.y * scale));
    const sw = Math.min(bitmap.width - sx, Math.round(rect.width * scale));
    const sh = Math.min(bitmap.height - sy, Math.round(rect.height * scale));

    if (sw < 1 || sh < 1) {
      throw new Error('Область не попала в кадр — попробуйте ещё раз.');
    }

    const canvas = new OffscreenCanvas(sw, sh);
    const ctx = canvas.getContext('2d');
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
    const pngBlob = await canvas.convertToBlob({ type: PNG_TYPE });

    const meta = {
      capturedAt: new Date().toISOString(),
      type: 'region',
      site: siteOf(payload.url),
      url: payload.url,
      title: payload.title || '',
      viewport,
      scroll: payload.scroll || { x: 0, y: 0 },
      region: {
        x: Math.round(rect.x * 100) / 100,
        y: Math.round(rect.y * 100) / 100,
        width: Math.round(rect.width * 100) / 100,
        height: Math.round(rect.height * 100) / 100,
      },
      image: { file: '', width: sw, height: sh },
      clipped: false,
    };

    const saved = await saveToInbox(root, pngBlob, meta, 'region');
    await setStatus(`Сохранено: inbox/${saved.file}`, 'ok');
    setBadge('✓', '#16a34a');
    return saved;
  } finally {
    bitmap.close();
  }
}

/* -------------------------------- Ошибки --------------------------------- */

function reportFailure(error) {
  const raw = error && error.message ? error.message : String(error);
  let message = raw;
  if (
    /Cannot access|must request permission|Missing host permission|Cannot access contents of url|The extensions gallery cannot be scripted/i.test(raw)
  ) {
    message =
      'На этой странице расширение работать не может: Chrome не разрешает доступ к служебным страницам и Chrome Web Store.';
  } else if (/<all_urls>|activeTab/i.test(raw)) {
    message = 'Нет доступа к вкладке. Откройте нужную страницу и вызовите расширение ещё раз.';
  }
  void setStatus(message, 'error');
  setBadge('!', '#dc2626');
  return { ok: false, error: message };
}

/* ------------------------------- Слушатели -------------------------------- */

// Обратный отсчёт перед съёмкой (если в окне расширения выбрана задержка):
// даёт время заново открыть выпадающее меню после закрытия окна расширения.
async function waitCountdown(delaySec) {
  const seconds = Math.max(0, Math.min(10, Math.round(Number(delaySec) || 0)));
  for (let s = seconds; s > 0; s -= 1) {
    setBadge(String(s), '#2563eb');
    await sleep(1000);
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || typeof message.type !== 'string') return undefined;

  if (message.type === 'start-pick') {
    waitCountdown(message.delaySec)
      .then(() => startElementPick())
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse(reportFailure(error)));
    return true;
  }

  if (message.type === 'pick-viewport') {
    waitCountdown(message.delaySec)
      .then(() => captureVisibleArea())
      .then((saved) => sendResponse({ ok: true, ...saved }))
      .catch((error) => sendResponse(reportFailure(error)));
    return true;
  }

  if (message.type === 'capture-fullpage') {
    waitCountdown(message.delaySec)
      .then(() => captureFullPage())
      .then((saved) => sendResponse({ ok: true, ...saved }))
      .catch((error) => sendResponse(reportFailure(error)));
    return true;
  }

  if (message.type === 'capture-sliced') {
    waitCountdown(message.delaySec)
      .then(() => captureSlicedPage())
      .then((result) => sendResponse({ ok: true, ...result }))
      .catch((error) => sendResponse(reportFailure(error)));
    return true;
  }

  if (message.type === 'pick-region') {
    waitCountdown(message.delaySec)
      .then(() => startRegionPick())
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse(reportFailure(error)));
    return true;
  }

  if (message.type === 'region-picked') {
    handleRegionPicked(message.payload, sender.tab)
      .then((saved) => sendResponse({ ok: true, ...saved }))
      .catch((error) => sendResponse(reportFailure(error)));
    return true;
  }

  if (message.type === 'element-picked') {
    handleElementPicked(message.payload, sender.tab)
      .then((saved) => sendResponse({ ok: true, ...saved }))
      .catch((error) => sendResponse(reportFailure(error)));
    return true;
  }

  if (message.type === 'pick-cancelled') {
    void setStatus('Выбор элемента отменён.', 'info');
    setBadge('', '#6b7280');
    sendResponse({ ok: true });
    return false;
  }

  return undefined;
});

chrome.commands.onCommand.addListener((command) => {
  let task = Promise.resolve();
  if (command === 'pick-element') task = startElementPick();
  else if (command === 'capture-viewport') task = captureVisibleArea();
  else if (command === 'capture-region') task = startRegionPick();
  else if (command === 'capture-fullpage') task = captureFullPage();
  else if (command === 'capture-sliced') task = captureSlicedPage();
  task.catch((error) => reportFailure(error));
});
