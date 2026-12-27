/* Галерея референсов внутри расширения RefApp.
   Читает выбранную в настройках папку через File System Access API (без сервера).
   Папки верхнего уровня = теги; клик по картинке копирует её в буфер обмена. */

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp']);
const NO_FOLDER = 'Без папки';
// Папка со снимками, которые ещё не разобраны по тегам. В галерее это
// отдельная кнопка-иконка в конце ряда тегов.
const INBOX_DIR = 'inbox';
const INBOX_LABEL = 'Не разобрано';
const INBOX_TAG = 'inbox';
// Префикс имени архива, который скачивается из галереи.
const ARCHIVE_NAME_PREFIX = 'refapp_pictografica_ru';

const SORT_OPTIONS = [
  { value: 'date-desc', label: 'Сначала новые' },
  { value: 'date-asc', label: 'Сначала старые' },
  { value: 'name-asc', label: 'Имя: А → Я' },
  { value: 'name-desc', label: 'Имя: Я → А' },
  { value: 'site-asc', label: 'Сайт: А → Я' },
  { value: 'size-desc', label: 'Размер файла: больше → меньше' },
];

const ICONS = {
  copy: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  more: '<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>',
  check: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>',
  inbox: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>',
};

const els = {
  gallery: document.getElementById('gallery'),
  tags: document.getElementById('tags'),
  search: document.getElementById('search'),
  searchClear: document.getElementById('search-clear'),
  sort: document.getElementById('sort'),
  sortMenu: document.getElementById('sort-menu'),
  siteFilter: document.getElementById('site-filter'),
  siteMenu: document.getElementById('site-menu'),
  size: document.getElementById('size'),
  zoomOut: document.getElementById('zoom-out'),
  zoomIn: document.getElementById('zoom-in'),
  refresh: document.getElementById('refresh'),
  resetFilters: document.getElementById('reset-filters'),
  selectAll: document.getElementById('select-all'),
  clearSelectionBtn: document.getElementById('clear-selection'),
  deleteSelected: document.getElementById('delete-selected'),
  empty: document.getElementById('empty'),
  toast: document.getElementById('toast'),
  lightbox: document.getElementById('lightbox'),
  lbClose: document.getElementById('lb-close'),
  lbImg: document.getElementById('lb-img'),
  lbName: document.getElementById('lb-name'),
  lbCopy: document.getElementById('lb-copy'),
  lbCopyRow: document.getElementById('lb-copy-row'),
  lbOpen: document.getElementById('lb-open'),
  lbEdit: document.getElementById('lb-edit'),
  lbSave: document.getElementById('lb-save'),
  lbCancelEdit: document.getElementById('lb-cancel-edit'),
  lbDelete: document.getElementById('lb-delete'),
  lbEditForm: document.getElementById('lb-edit-form'),
  lbMeta: document.getElementById('lb-meta'),
  lbIconRow: document.getElementById('lb-icon-row'),
  accessBar: document.getElementById('access-bar'),
  accessText: document.getElementById('access-text'),
  grantAccess: document.getElementById('grant-access'),
};

const state = {
  items: [],
  tags: [],
  activeTag: 'all',
  site: 'all',
  sort: 'date-desc',
  query: '',
  cardWidth: 318,
  inboxCount: 0,
};

const LS_SIZE = 'refgallery.cardWidth';
const LS_SORT = 'refgallery.sort';
const LS_TAG = 'refgallery.tag';
const LS_SITE = 'refgallery.site';

let lastLoadAt = 0;
let lightboxItem = null;
let editing = false;
let editFields = null;
let savingEdit = false;
let toastTimer = null;
let rootHandle = null;
let objectUrls = [];
let accessMode = 'options';
let sortDropdown = null;
let siteDropdown = null;
let openDropdown = null;
const selectedIds = new Set();

/* ------------------------------- настройки -------------------------------- */

function readStorage(key, fallback) {
  try {
    const value = localStorage.getItem(key);
    return value === null ? fallback : value;
  } catch (_) {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch (_) {
    /* ignore */
  }
}

function removeStorage(key) {
  try {
    localStorage.removeItem(key);
  } catch (_) {
    /* ignore */
  }
}

function formatDate(ms) {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('ru-RU', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return '';
  if (bytes < 1024) return bytes + ' Б';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1).replace('.', ',') + ' КБ';
  return (bytes / (1024 * 1024)).toFixed(1).replace('.', ',') + ' МБ';
}

function typeLabel(type) {
  const map = {
    element: 'Элемент',
    region: 'Область',
    viewport: 'Видимый экран',
    fullpage: 'Вся страница',
    fullpage_crop: 'Фрагмент страницы',
    fullpage_part: 'Часть страницы',
    reference: 'Референс',
  };
  return map[type] || type || '';
}

function showToast(message, kind) {
  els.toast.dataset.mode = '';
  els.toast.textContent = message;
  els.toast.className = 'toast' + (kind ? ' ' + kind : '');
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    els.toast.hidden = true;
  }, 2600);
}

/* ---------------------------- выделение картинок --------------------------- */

// Чекбокс на картинке (появляется при наведении) — можно выделить несколько
// снимков. Пока выделение не пустое, внизу висит тост с кнопкой: для одной
// картинки «Скопировать», для нескольких — «Скачать архив» (Chrome не умеет
// класть несколько картинок в буфер обмена за один раз).

function selectedItems() {
  if (!selectedIds.size) return [];
  return state.items.filter((item) => selectedIds.has(item.id));
}

function renderSelectionToast() {
  const count = selectedIds.size;
  if (!count) {
    if (els.toast.dataset.mode === 'selection') {
      els.toast.hidden = true;
      els.toast.dataset.mode = '';
    }
    return;
  }
  clearTimeout(toastTimer);
  els.toast.dataset.mode = 'selection';
  els.toast.className = 'toast action';
  els.toast.innerHTML = '';
  const text = document.createElement('span');
  text.className = 'toast-text';
  text.textContent = 'Выбрано: ' + count;
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'toast-action';
  btn.textContent = count === 1 ? 'Скопировать' : 'Скачать архив';
  btn.addEventListener('click', (event) => {
    event.stopPropagation();
    copySelected();
  });
  els.toast.append(text, btn);
  els.toast.hidden = false;
}

function updateCardSelection(card, btn, selected) {
  card.classList.toggle('selected', selected);
  if (!btn) return;
  btn.setAttribute('aria-pressed', selected ? 'true' : 'false');
  btn.setAttribute('aria-label', selected ? 'Снять выделение' : 'Выбрать картинку');
}

function toggleSelection(item, card, btn) {
  if (selectedIds.has(item.id)) selectedIds.delete(item.id);
  else selectedIds.add(item.id);
  updateCardSelection(card, btn, selectedIds.has(item.id));
  renderSelectionToast();
  updateSelectionButtons();
}

// Нижняя панель выбора («Выбрать все», «Снять выделение», удалить выбранные):
// появляется только когда пользователь отметил хотя бы один чекбокс на картинке.
// «Выбрать все» работает с текущей выборкой (активный тег, сайт и поиск).
function updateSelectionButtons() {
  const visible = els.gallery ? els.gallery.querySelectorAll('.card').length : 0;
  const selected = selectedIds.size;
  if (bulkDeleteArmed && (selected === 0 || selected !== bulkDeleteCount)) resetBulkDelete();
  if (els.selectAll) els.selectAll.hidden = visible === 0;
  if (els.clearSelectionBtn) els.clearSelectionBtn.hidden = selected === 0;
  const controls = els.selectAll ? els.selectAll.closest('.selection-controls') : null;
  if (controls) controls.hidden = selected === 0;
}

function applySelectionToCards() {
  for (const card of els.gallery.querySelectorAll('.card')) {
    const btn = card.querySelector('.card-select');
    updateCardSelection(card, btn, selectedIds.has(card.dataset.id));
  }
  renderSelectionToast();
  updateSelectionButtons();
}

function clearSelection() {
  if (!selectedIds.size) return;
  selectedIds.clear();
  applySelectionToCards();
}

function selectAllVisible() {
  const cards = Array.from(els.gallery.querySelectorAll('.card'));
  if (!cards.length) return;
  let changed = false;
  for (const card of cards) {
    if (!selectedIds.has(card.dataset.id)) {
      selectedIds.add(card.dataset.id);
      changed = true;
    }
  }
  if (changed) applySelectionToCards();
}

function pruneSelection() {
  if (!selectedIds.size) return;
  const ids = new Set(state.items.map((item) => item.id));
  let changed = false;
  for (const id of Array.from(selectedIds)) {
    if (!ids.has(id)) {
      selectedIds.delete(id);
      changed = true;
    }
  }
  if (changed) {
    renderSelectionToast();
    updateSelectionButtons();
  }
}

/* ------------------------ подсказка при наведении ------------------------- */

let hoverTip = null;

function getHoverTip() {
  if (hoverTip) return hoverTip;
  hoverTip = document.createElement('div');
  hoverTip.className = 'hover-tip';
  hoverTip.setAttribute('aria-hidden', 'true');
  hoverTip.hidden = true;
  document.body.appendChild(hoverTip);
  return hoverTip;
}

// Подсказка появляется по центру наведённой иконки: под ней, а если снизу
// нет места — над ней; за края окна не выходит.
function positionHoverTip(tip, el) {
  const rect = el.getBoundingClientRect();
  const margin = 8;
  const gap = 8;
  const width = tip.offsetWidth;
  const height = tip.offsetHeight;
  let left = rect.left + rect.width / 2 - width / 2;
  left = Math.max(margin, Math.min(left, window.innerWidth - width - margin));
  const below = rect.bottom + gap;
  const above = rect.top - height - gap;
  let top;
  if (below + height <= window.innerHeight - margin) top = below;
  else if (above >= margin) top = above;
  else top = Math.max(margin, Math.min(below, window.innerHeight - height - margin));
  tip.style.left = Math.round(left) + 'px';
  tip.style.top = Math.round(top) + 'px';
}

function showHoverTip(el, text) {
  const label = text || '';
  if (!label) return;
  const tip = getHoverTip();
  if (tip.textContent !== label) tip.textContent = label;
  tip.hidden = false;
  tip.classList.remove('show');
  positionHoverTip(tip, el);
  requestAnimationFrame(() => {
    if (!tip.hidden) tip.classList.add('show');
  });
}

function hideHoverTip() {
  if (!hoverTip) return;
  hoverTip.classList.remove('show');
  hoverTip.hidden = true;
}

function attachHoverTip(el, label) {
  const text = typeof label === 'function' ? label : () => label;
  el.addEventListener('mouseenter', () => {
    const value = text();
    if (value) showHoverTip(el, value);
  });
  el.addEventListener('mouseleave', hideHoverTip);
  el.addEventListener('mousedown', hideHoverTip);
}

/* ------------------------------ чтение папки ------------------------------ */

function extOf(name) {
  const i = name.lastIndexOf('.');
  return i === -1 ? '' : name.slice(i + 1).toLowerCase();
}

function normalizeSite(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/^www\./, '');
}

function siteFromMeta(meta) {
  if (!meta || typeof meta !== 'object') return '';
  if (typeof meta.site === 'string' && meta.site.trim()) return normalizeSite(meta.site);
  if (typeof meta.url === 'string' && meta.url.trim()) {
    try {
      return normalizeSite(new URL(meta.url).hostname);
    } catch (_) {
      return '';
    }
  }
  return '';
}

async function scanHandle(root) {
  const items = [];
  const urls = [];

  async function readTagName(dirHandle, fallback) {
    try {
      const tagHandle = await dirHandle.getFileHandle('tag.json');
      const parsed = JSON.parse(await (await tagHandle.getFile()).text());
      const name = parsed && (parsed.name || parsed.title || parsed.label);
      if (typeof name === 'string' && name.trim()) return name.trim();
    } catch (_) {
      /* tag.json отсутствует — используем имя папки */
    }
    return fallback;
  }

  async function walk(dir, relDir, tagName, inInbox) {
    for await (const entry of dir.values()) {
      if (entry.kind === 'directory') {
        const lowerName = entry.name.toLowerCase();
        if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
        if (!relDir && lowerName === INBOX_DIR) {
          // Неразобранные снимки — не обычный тег, а отдельная иконка в конце тегов.
          await walk(entry, entry.name, INBOX_LABEL, true);
          continue;
        }
        const nextRel = relDir ? relDir + '/' + entry.name : entry.name;
        let nextTag = tagName;
        if (!relDir) {
          // Папка верхнего уровня = тег; отображаемое имя можно задать в tag.json.
          nextTag = await readTagName(entry, entry.name);
        }
        await walk(entry, nextRel, nextTag, inInbox);
        continue;
      }
      if (entry.kind !== 'file') continue;

      const ext = extOf(entry.name);
      if (!IMAGE_EXTS.has(ext)) continue;

      let file;
      try {
        file = await entry.getFile();
      } catch (_) {
        continue;
      }

      let meta = null;
      const base = entry.name.slice(0, -(ext.length + 1));
      try {
        const jsonHandle = await dir.getFileHandle(base + '.json');
        const parsed = JSON.parse(await (await jsonHandle.getFile()).text());
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) meta = parsed;
      } catch (_) {
        /* сайдкар отсутствует или не JSON — не страшно */
      }

      const rel = relDir ? relDir + '/' + entry.name : entry.name;
      const segments = rel.split('/');
      const folder = segments.length > 1 ? tagName || segments[0] : root.name || NO_FOLDER;
      const capturedMs =
        meta && meta.capturedAt ? Date.parse(meta.capturedAt) || file.lastModified : file.lastModified;

      const element = meta && meta.element && typeof meta.element === 'object' ? meta.element : null;
      const region = meta && meta.region && typeof meta.region === 'object' ? meta.region : null;

      const rawAnnotation = meta && typeof meta.annotation === 'string' ? meta.annotation : '';
      const annotation = rawAnnotation.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const description =
        meta && typeof meta.description === 'string' && meta.description.trim()
          ? meta.description.trim()
          : '';
      const metaLabel =
        meta && typeof meta.label === 'string' && meta.label.trim() ? meta.label.trim() : description;
      const author = meta && typeof meta.author === 'string' ? meta.author.trim() : '';
      let tags = [];
      if (meta && Array.isArray(meta.tags)) {
        tags = meta.tags.filter((tag) => typeof tag === 'string' && tag.trim()).map((tag) => tag.trim());
      } else if (meta && typeof meta.tags === 'string') {
        tags = meta.tags.split(',').map((tag) => tag.trim()).filter(Boolean);
      }

      const imageMeta = meta && meta.image && typeof meta.image === 'object' ? meta.image : null;
      const aspect =
        imageMeta && Number(imageMeta.width) > 0 && Number(imageMeta.height) > 0
          ? Number(imageMeta.width) / Number(imageMeta.height)
          : 0;

      const url = URL.createObjectURL(file);
      urls.push(url);

      items.push({
        id: rel,
        name: entry.name,
        folder,
        tagDir: relDir ? relDir.split('/')[0] : '',
        relDir: relDir || '',
        relPath: rel,
        url,
        size: file.size,
        mtimeMs: file.lastModified,
        capturedAtMs: capturedMs,
        capturedAt: new Date(capturedMs).toISOString(),
        site: siteFromMeta(meta),
        type: (meta && typeof meta.type === 'string' && meta.type) || '',
        label: metaLabel
          ? metaLabel
          : element && element.label
            ? String(element.label)
            : region
              ? 'Область'
              : annotation.slice(0, 120),
        description: description || annotation,
        tags,
        author,
        pageTitle: meta && meta.title ? String(meta.title) : '',
        pageUrl: meta && meta.url ? String(meta.url) : '',
        selector: element && element.selector ? String(element.selector) : '',
        elementStyle:
          element && element.style && typeof element.style === 'object' && !Array.isArray(element.style)
            ? element.style
            : null,
        clipped: Boolean(meta && meta.clipped),
        note: meta && typeof meta.note === 'string' ? meta.note.trim() : '',
        partIndex: meta && meta.part && Number(meta.part.index) > 0 ? Math.round(Number(meta.part.index)) : 0,
        partTotal: meta && meta.part && Number(meta.part.total) > 0 ? Math.round(Number(meta.part.total)) : 0,
        hasMeta: Boolean(meta),
        inbox: Boolean(inInbox),
        aspect,
      });
    }
  }

  await walk(root, '', '', false);
  return { items, urls };
}

function revokeUrls(urls) {
  for (const url of urls) {
    try {
      URL.revokeObjectURL(url);
    } catch (_) {
      /* ignore */
    }
  }
}

function revokeAllUrls() {
  revokeUrls(objectUrls);
  objectUrls = [];
}

function hideAccessBar() {
  els.accessBar.hidden = true;
}

function showBlocked(message, buttonLabel, mode) {
  accessMode = mode;
  state.inboxCount = 0;
  syncResetFilters();
  els.accessText.textContent = message;
  els.grantAccess.textContent = buttonLabel;
  els.accessBar.hidden = false;
  els.tags.innerHTML = '';
  els.gallery.innerHTML = '';
  els.gallery.hidden = true;
  els.empty.hidden = true;
  els.empty.textContent = '';
  revokeAllUrls();
}

// Латинские названия тегов (например, FAQ) сортируем так, как они читаются по-русски,
// чтобы они вставали на своё место в алфавитном ряду: FAQ → «ФАК» — перед «Футер».
const LATIN_TO_CYRILLIC = {
  A: 'А', B: 'Б', C: 'К', D: 'Д', E: 'Е', F: 'Ф', G: 'Г', H: 'Х', I: 'И',
  J: 'Ж', K: 'К', L: 'Л', M: 'М', N: 'Н', O: 'О', P: 'П', Q: 'К', R: 'Р',
  S: 'С', T: 'Т', U: 'У', V: 'В', W: 'В', X: 'К', Y: 'И', Z: 'З',
};

function tagSortKey(name) {
  return String(name || '')
    .toUpperCase()
    .replace(/[A-Z]/g, (ch) => LATIN_TO_CYRILLIC[ch] || ch);
}

function rebuildTags() {
  pruneSelection();
  const tagMap = new Map();
  let inboxCount = 0;
  for (const item of state.items) {
    if (item.inbox) {
      inboxCount += 1;
      continue;
    }
    tagMap.set(item.folder, (tagMap.get(item.folder) || 0) + 1);
  }
  state.inboxCount = inboxCount;
  state.tags = Array.from(tagMap, ([name, count]) => ({ name, count })).sort((a, b) => {
    if (a.name === NO_FOLDER) return 1;
    if (b.name === NO_FOLDER) return -1;
    return tagSortKey(a.name).localeCompare(tagSortKey(b.name), 'ru', { numeric: true, sensitivity: 'base' });
  });

  if (state.activeTag === INBOX_TAG) {
    if (!inboxCount) {
      state.activeTag = 'all';
      removeStorage(LS_TAG);
    }
    return;
  }
  if (state.activeTag !== 'all' && !state.tags.some((tag) => tag.name === state.activeTag)) {
    state.activeTag = 'all';
    removeStorage(LS_TAG);
  }
}

function itemMatchesTag(item, activeTag) {
  if (activeTag === 'all') return true;
  if (activeTag === INBOX_TAG) return Boolean(item.inbox);
  return !item.inbox && item.folder === activeTag;
}

async function loadData() {
  lastLoadAt = Date.now();
  if (!rootHandle) return;

  try {
    const { items, urls } = await scanHandle(rootHandle);
    const oldUrls = objectUrls;
    objectUrls = urls;
    revokeUrls(oldUrls);

    state.items = items;
    rebuildTags();

    hideAccessBar();
    renderTags();
    renderSiteOptions();
    render();
  } catch (error) {
    console.error('Не удалось прочитать папку:', error);
    state.items = [];
    state.tags = [];
    state.inboxCount = 0;
    renderTags();
    els.gallery.innerHTML = '';
    els.gallery.hidden = true;
    els.empty.hidden = false;
    els.empty.textContent =
      'Не удалось прочитать папку «' +
      ((rootHandle && rootHandle.name) || '') +
      '»: ' +
      (error && error.message ? error.message : error) +
      '. Если это ошибка доступа — нажми «Обновить» и подтверди доступ.';
  }
}

async function ensureAccess() {
  lastLoadAt = Date.now();
  let handle = null;
  try {
    handle = await getRootDir();
  } catch (_) {
    handle = null;
  }
  rootHandle = handle || null;

  if (!rootHandle) {
    state.items = [];
    state.tags = [];
    showBlocked(
      'Папка для галереи не выбрана. Откройте настройки расширения и выберите корень проекта — папку для референсов.',
      'Открыть настройки',
      'options'
    );
    return;
  }

  if (rootHandle.name && rootHandle.name.toLowerCase() === 'inbox') {
    state.items = [];
    state.tags = [];
    showBlocked(
      'Сейчас в настройках расширения выбрана папка inbox — она не показывается в галерее. Выберите корень проекта — папку с тегами.',
      'Открыть настройки',
      'options'
    );
    return;
  }

  let perm = 'prompt';
  try {
    perm = await rootHandle.queryPermission({ mode: 'read' });
  } catch (_) {
    perm = 'prompt';
  }

  if (perm === 'granted') {
    hideAccessBar();
    await loadData();
    return;
  }

  const name = rootHandle.name || '';
  if (perm === 'prompt') {
    showBlocked(
      'Нужно подтвердить доступ к папке «' + name + '», чтобы галерея могла прочитать изображения.',
      'Подтвердить доступ',
      'grant'
    );
  } else {
    showBlocked(
      'Нет доступа к папке «' + name + '». Выберите папку заново в настройках расширения.',
      'Открыть настройки',
      'options'
    );
  }
}

async function onGrantClick() {
  if (accessMode === 'options' || !rootHandle) {
    if (window.chrome && chrome.runtime && typeof chrome.runtime.openOptionsPage === 'function') {
      chrome.runtime.openOptionsPage();
    }
    return;
  }
  try {
    const result = await rootHandle.requestPermission({ mode: 'read' });
    if (result === 'granted') {
      hideAccessBar();
      await loadData();
    } else {
      showBlocked(
        'Доступ к папке «' +
          rootHandle.name +
          '» не предоставлен. Без него галерея не сможет прочитать изображения.',
        'Подтвердить доступ',
        'grant'
      );
    }
  } catch (error) {
    showBlocked(
      'Не удалось подтвердить доступ: ' + (error && error.message ? error.message : error),
      'Подтвердить доступ',
      'grant'
    );
  }
}

/* --------------------------------- теги ----------------------------------- */

function renderTags() {
  els.tags.innerHTML = '';

  const makeTag = (name, count, label) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tag' + (state.activeTag === name ? ' active' : '');
    btn.textContent = label;
    btn.title = label + ' — ' + count + ' изобр.';
    btn.addEventListener('click', () => setTag(name));
    els.tags.appendChild(btn);
  };

  makeTag('all', state.items.length, 'Все');
  for (const tag of state.tags) makeTag(tag.name, tag.count, tag.name);

  if (state.inboxCount > 0) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'tag tag-inbox' + (state.activeTag === INBOX_TAG ? ' active' : '');
    btn.title = INBOX_LABEL + ' — ' + state.inboxCount + ' изобр.';
    btn.setAttribute('aria-label', INBOX_LABEL + ' — ' + state.inboxCount + ' изображений');
    btn.innerHTML = ICONS.inbox;
    btn.addEventListener('click', () => setTag(INBOX_TAG));
    els.tags.appendChild(btn);
  }
}

function setTag(name) {
  state.activeTag = name;
  if (name === 'all') removeStorage(LS_TAG);
  else writeStorage(LS_TAG, name);
  renderTags();
  renderSiteOptions();
  render();
}

/* --------------------------- выпадающие списки ----------------------------- */

function createDropdown(root, button, menu, onChange) {
  let options = [];
  let value = '';
  let isOpen = false;

  const api = {
    open,
    close,
    isOpen: () => isOpen,
    getValue: () => value,
    setOptions,
    setValue,
  };

  function renderLabel() {
    const current = options.find((option) => option.value === value);
    const label = button.querySelector('.dropdown-label');
    if (label) label.textContent = current ? current.label : '';
  }

  function syncSelection() {
    for (const item of menu.children) {
      const selected = item.dataset.value === value;
      item.classList.toggle('selected', selected);
      item.setAttribute('aria-selected', selected ? 'true' : 'false');
    }
    renderLabel();
  }

  function renderMenu() {
    menu.innerHTML = '';
    for (const option of options) {
      const item = document.createElement('button');
      item.type = 'button';
      item.className = 'dropdown-option';
      item.setAttribute('role', 'option');
      item.dataset.value = option.value;
      item.textContent = option.label;
      item.addEventListener('click', (event) => {
        event.stopPropagation();
        setValue(option.value, true);
        close(true);
      });
      menu.appendChild(item);
    }
    syncSelection();
  }

  function setOptions(nextOptions, nextValue) {
    options = nextOptions.map((option) => ({ value: option.value, label: option.label }));
    let target = nextValue !== undefined ? nextValue : value;
    if (!options.some((option) => option.value === target)) {
      target = options.length ? options[0].value : '';
    }
    value = target;
    renderMenu();
  }

  function setValue(nextValue, fireChange) {
    const exists = options.some((option) => option.value === nextValue);
    const target = exists ? nextValue : options.length ? options[0].value : '';
    if (target === value && !fireChange) return;
    value = target;
    syncSelection();
    if (fireChange && exists) onChange(value);
  }

  function close(returnFocus) {
    if (!isOpen) return;
    isOpen = false;
    menu.hidden = true;
    root.classList.remove('open');
    button.setAttribute('aria-expanded', 'false');
    if (openDropdown === api) openDropdown = null;
    if (returnFocus) button.focus({ preventScroll: true });
  }

  function open() {
    if (isOpen) return;
    if (openDropdown && openDropdown !== api) openDropdown.close(false);
    openDropdown = api;
    isOpen = true;
    menu.hidden = false;
    root.classList.add('open');
    button.setAttribute('aria-expanded', 'true');
    const selected = menu.querySelector('.dropdown-option.selected');
    const target = selected || menu.firstElementChild;
    if (target) target.focus({ preventScroll: true });
  }

  button.setAttribute('aria-haspopup', 'listbox');
  button.setAttribute('aria-expanded', 'false');
  menu.setAttribute('role', 'listbox');

  button.addEventListener('click', (event) => {
    event.stopPropagation();
    if (isOpen) close(false);
    else open();
  });

  button.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!isOpen) open();
    } else if (event.key === 'Escape' && isOpen) {
      event.preventDefault();
      close(true);
    }
  });

  menu.addEventListener('keydown', (event) => {
    const items = Array.from(menu.querySelectorAll('.dropdown-option'));
    if (!items.length) return;
    const index = items.indexOf(document.activeElement);
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      items[index + 1 < items.length ? index + 1 : 0].focus();
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      items[index - 1 >= 0 ? index - 1 : items.length - 1].focus();
    } else if (event.key === 'Home') {
      event.preventDefault();
      items[0].focus();
    } else if (event.key === 'End') {
      event.preventDefault();
      items[items.length - 1].focus();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    } else if (event.key === 'Tab') {
      close(false);
    }
  });

  menu.addEventListener('click', (event) => event.stopPropagation());

  return api;
}

function renderSiteOptions() {
  const scopedItems = state.items.filter((item) => itemMatchesTag(item, state.activeTag));
  const counts = new Map();
  for (const item of scopedItems) {
    if (!item.site) continue;
    counts.set(item.site, (counts.get(item.site) || 0) + 1);
  }
  const sites = Array.from(counts, ([name, count]) => ({ name, count })).sort((a, b) =>
    a.name.localeCompare(b.name, 'ru', { numeric: true, sensitivity: 'base' })
  );

  if (state.site !== 'all' && !sites.some((site) => site.name === state.site)) {
    state.site = 'all';
    removeStorage(LS_SITE);
  }

  const options = [{ value: 'all', label: 'Все сайты' }];
  for (const site of sites) {
    options.push({ value: site.name, label: site.name + ' (' + site.count + ')' });
  }
  if (siteDropdown) siteDropdown.setOptions(options, state.site);
  els.siteFilter.title = sites.length ? 'Фильтр по сайту' : 'В этой папке нет сайтов в метаданных';
}

function filteredSorted() {
  const query = state.query.trim().toLowerCase();

  const list = state.items.filter((item) => {
    if (!itemMatchesTag(item, state.activeTag)) return false;
    if (state.site !== 'all' && item.site !== state.site) return false;
    if (!query) return true;
    const haystack = [
      item.name,
      item.folder,
      item.site,
      item.label,
      item.description,
      item.author,
      (item.tags || []).join(' '),
      item.pageTitle,
      item.pageUrl,
      item.selector,
    ]
      .join(' ')
      .toLowerCase();
    return haystack.includes(query);
  });

  const comparators = {
    'date-desc': (a, b) => b.capturedAtMs - a.capturedAtMs,
    'date-asc': (a, b) => a.capturedAtMs - b.capturedAtMs,
    'name-asc': (a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true, sensitivity: 'base' }),
    'name-desc': (a, b) => b.name.localeCompare(a.name, 'ru', { numeric: true, sensitivity: 'base' }),
    'site-asc': (a, b) =>
      (a.site || 'яя').localeCompare(b.site || 'яя', 'ru', { numeric: true, sensitivity: 'base' }) ||
      b.capturedAtMs - a.capturedAtMs,
    'size-desc': (a, b) => b.size - a.size,
  };
  const cmp = comparators[state.sort] || comparators['date-desc'];

  return list.sort(cmp);
}

/* --------------------------------- вывод ---------------------------------- */

let layoutRaf = 0;

function scheduleLayout() {
  if (layoutRaf) return;
  layoutRaf = requestAnimationFrame(() => {
    layoutRaf = 0;
    layoutGallery();
  });
}

// Раскладываем карточки колонками сами (masonry): колонки всегда занимают всю ширину,
// а если карточек меньше, чем помещается колонок, — центрируем их.
function layoutGallery() {
  const cards = Array.from(els.gallery.children).filter((el) => el.classList && el.classList.contains('card'));
  const containerW = els.gallery.clientWidth;
  if (!cards.length || !containerW) {
    els.gallery.style.height = 'auto';
    return;
  }

  const gap = 24;
  const maxCols = Math.max(1, Math.floor((containerW + gap) / (state.cardWidth + gap)));

  let cols;
  let colW;
  let offsetX = 0;
  if (cards.length >= maxCols) {
    cols = maxCols;
    colW = (containerW - (cols - 1) * gap) / cols;
  } else {
    cols = Math.max(1, cards.length);
    colW = state.cardWidth;
    const totalW = cols * colW + (cols - 1) * gap;
    offsetX = Math.max(0, (containerW - totalW) / 2);
  }

  for (const card of cards) card.style.width = colW + 'px';
  const heights = cards.map((card) => card.offsetHeight);

  const colHeights = new Array(cols).fill(0);
  cards.forEach((card, i) => {
    let col = 0;
    for (let c = 1; c < cols; c++) {
      if (colHeights[c] < colHeights[col] - 0.5) col = c;
    }
    card.style.left = offsetX + col * (colW + gap) + 'px';
    card.style.top = colHeights[col] + 'px';
    colHeights[col] += heights[i] + gap;
  });

  const maxH = Math.max.apply(null, colHeights) - gap;
  els.gallery.style.height = Math.max(0, Math.round(maxH)) + 'px';
}

function applySize() {
  els.size.value = String(state.cardWidth);
  layoutGallery();
}

function hasActiveFilters() {
  return state.activeTag !== 'all' || state.site !== 'all' || state.query.trim() !== '';
}

// Кнопка «Сбросить фильтры» видна всегда, но активна только когда выбран тег,
// сайт или есть текст в поиске.
function syncResetFilters() {
  if (els.resetFilters) els.resetFilters.disabled = !hasActiveFilters();
}

function render() {
  const list = filteredSorted();
  syncResetFilters();

  els.gallery.innerHTML = '';
  const frag = document.createDocumentFragment();
  for (const item of list) frag.appendChild(buildCard(item));
  els.gallery.appendChild(frag);
  els.gallery.hidden = list.length === 0;
  layoutGallery();
  updateSelectionButtons();

  els.empty.hidden = list.length !== 0;
  if (list.length === 0) {
    if (!state.items.length) {
      els.empty.textContent =
        'В выбранной папке пока нет изображений. Сделай снимок через RefApp и нажми «Обновить» — картинка появится здесь.';
    } else {
      els.empty.textContent = 'Ничего не найдено. Попробуй другой тег или очисти поиск.';
    }
  }
}

function buildCard(item) {
  const card = document.createElement('article');
  card.className = 'card';
  card.dataset.id = item.id;

  const isSelected = selectedIds.has(item.id);
  if (isSelected) card.classList.add('selected');

  const selectBtn = document.createElement('button');
  selectBtn.type = 'button';
  selectBtn.className = 'card-select';
  selectBtn.setAttribute('aria-label', isSelected ? 'Снять выделение' : 'Выбрать картинку');
  selectBtn.setAttribute('aria-pressed', isSelected ? 'true' : 'false');
  selectBtn.innerHTML = ICONS.check;
  attachHoverTip(selectBtn, () => (selectedIds.has(item.id) ? 'Снять выделение' : 'Выбрать картинку'));
  selectBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    toggleSelection(item, card, selectBtn);
  });
  card.appendChild(selectBtn);

  const img = document.createElement('img');
  img.src = item.url;
  img.alt = item.label || item.name;
  img.loading = 'eager';
  img.decoding = 'async';
  img.draggable = false;
  if (item.aspect > 0) img.style.aspectRatio = String(item.aspect);
  img.addEventListener('load', scheduleLayout);
  img.addEventListener('error', scheduleLayout);
  img.addEventListener('click', () => copyItem(item, card));
  card.appendChild(img);

  const actions = document.createElement('div');
  actions.className = 'card-actions';

  const openBtn = document.createElement('button');
  openBtn.type = 'button';
  openBtn.className = 'icon-btn';
  openBtn.setAttribute('aria-label', 'Открыть превью и детали');
  openBtn.innerHTML = ICONS.more;
  attachHoverTip(openBtn, 'Открыть превью и детали');
  openBtn.addEventListener('click', (event) => {
    event.stopPropagation();
    openLightbox(item);
  });

  actions.append(openBtn);
  card.appendChild(actions);

  const badge = document.createElement('div');
  badge.className = 'copied-badge';
  badge.innerHTML = ICONS.check + '<span>Скопировано</span>';
  card.appendChild(badge);

  return card;
}

/* ----------------------------- копирование в буфер ------------------------- */

async function imageToPngBlob(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const blob = await res.blob();
  if (blob.type === 'image/png') return blob;

  const bitmap = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0);
  if (typeof bitmap.close === 'function') bitmap.close();

  return await new Promise((resolve, reject) => {
    canvas.toBlob((png) => {
      if (png) resolve(png);
      else reject(new Error('Не удалось преобразовать изображение в PNG'));
    }, 'image/png');
  });
}

async function copyItem(item, card) {
  hideHoverTip();
  if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
    showToast('Браузер не поддерживает копирование картинок в буфер. Открой галерею в Chrome.', 'error');
    return;
  }

  try {
    const pngPromise = imageToPngBlob(item.url);
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngPromise })]);
    } catch (firstError) {
      const blob = await pngPromise;
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    }

    if (card) {
      card.classList.add('copied');
      setTimeout(() => card.classList.remove('copied'), 1200);
    }
    showToast('Картинка скопирована — вставляй в Figma или чат', 'ok');
  } catch (error) {
    console.error('Не удалось скопировать картинку:', error);
    showToast('Не удалось скопировать картинку: ' + (error && error.message ? error.message : error), 'error');
  }
}

/* ---------------------- копирование выделенных / ZIP ----------------------- */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// Простой ZIP без сжатия (store): картинки уже сжаты, а формат должен читаться
// любым архиватором. Имена в UTF-8 (флаг 0x0800).
function buildZip(entries) {
  const encoder = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  const now = new Date();
  const dosTime = ((now.getHours() & 31) << 11) | ((now.getMinutes() & 63) << 5) | (Math.floor(now.getSeconds() / 2) & 31);
  const dosDate = (((now.getFullYear() - 1980) & 127) << 9) | (((now.getMonth() + 1) & 15) << 5) | (now.getDate() & 31);

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const data = entry.data;
    const crc = crc32(data);

    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true);
    local.setUint16(8, 0, true);
    local.setUint16(10, dosTime, true);
    local.setUint16(12, dosDate, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    parts.push(new Uint8Array(local.buffer), nameBytes, data);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint16(10, 0, true);
    cd.setUint16(12, dosTime, true);
    cd.setUint16(14, dosDate, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint16(30, 0, true);
    cd.setUint16(32, 0, true);
    cd.setUint16(34, 0, true);
    cd.setUint16(36, 0, true);
    cd.setUint32(38, 0, true);
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), nameBytes);

    offset += 30 + nameBytes.length + data.length;
  }

  let centralSize = 0;
  for (const part of central) centralSize += part.length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(4, 0, true);
  end.setUint16(6, 0, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);
  end.setUint16(20, 0, true);

  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

async function downloadSelectedZip(items) {
  const used = new Map();
  const entries = [];
  for (const item of items) {
    const res = await fetch(item.url, { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const blob = await res.blob();
    const data = new Uint8Array(await blob.arrayBuffer());
    let name = item.name || 'image-' + (entries.length + 1) + '.png';
    const seen = used.get(name) || 0;
    used.set(name, seen + 1);
    if (seen) {
      const dot = name.lastIndexOf('.');
      name = (dot > 0 ? name.slice(0, dot) : name) + '-' + (seen + 1) + (dot > 0 ? name.slice(dot) : '');
    }
    entries.push({ name, data });
  }
  const zip = buildZip(entries);
  const url = URL.createObjectURL(zip);
  const a = document.createElement('a');
  const d = new Date();
  const manifest = typeof chrome !== 'undefined' && chrome.runtime && chrome.runtime.getManifest
    ? chrome.runtime.getManifest()
    : null;
  const version = (manifest && manifest.version) || '0.0.0';
  a.href = url;
  a.download =
    ARCHIVE_NAME_PREFIX +
    '_' +
    version +
    '_' +
    d.getFullYear() +
    pad2(d.getMonth() + 1) +
    pad2(d.getDate()) +
    '_' +
    pad2(d.getHours()) +
    pad2(d.getMinutes()) +
    pad2(d.getSeconds()) +
    '.zip';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return { fileName: a.download, count: entries.length };
}

// Одна выбранная картинка — в буфер обмена (PNG). Несколько — Chrome не умеет
// записывать несколько ClipboardItem за раз, поэтому скачиваем ZIP-архив.
async function copySelected() {
  const items = selectedItems();
  if (!items.length) return;
  hideHoverTip();

  if (items.length === 1) {
    if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
      showToast('Браузер не поддерживает копирование картинок в буфер. Открой галерею в Chrome.', 'error');
      return;
    }
    try {
      const blob = await imageToPngBlob(items[0].url);
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
      clearSelection();
      showToast('Картинка скопирована — вставляй в Figma или чат', 'ok');
    } catch (error) {
      console.error('Не удалось скопировать картинку:', error);
      showToast('Не удалось скопировать картинку: ' + (error && error.message ? error.message : error), 'error');
    }
    return;
  }

  try {
    const result = await downloadSelectedZip(items);
    clearSelection();
    showToast('Скачан архив: ' + result.fileName, 'ok');
  } catch (error) {
    console.error('Не удалось собрать архив:', error);
    showToast('Не удалось скачать архив: ' + (error && error.message ? error.message : error), 'error');
  }
}

/* -------------------------------- удаление -------------------------------- */

async function ensureWriteAccess() {
  if (!rootHandle) return false;
  try {
    let perm = await rootHandle.queryPermission({ mode: 'readwrite' });
    if (perm === 'granted') return true;
    if (perm === 'prompt') perm = await rootHandle.requestPermission({ mode: 'readwrite' });
    return perm === 'granted';
  } catch (error) {
    console.error('Не удалось получить доступ на запись:', error);
    return false;
  }
}

async function resolveItemDir(item) {
  let dir = rootHandle;
  const parts = item.relDir ? item.relDir.split('/').filter(Boolean) : [];
  for (const part of parts) dir = await dir.getDirectoryHandle(part);
  return dir;
}

function sidecarName(imageName) {
  const ext = extOf(imageName);
  return (ext ? imageName.slice(0, -(ext.length + 1)) : imageName) + '.json';
}

// Удаляет картинку и (если есть) её .json. Если картинка удалена, а .json — нет,
// возвращает jsonError, чтобы интерфейс всё равно убрал карточку.
async function deleteItemFiles(item) {
  const dir = await resolveItemDir(item);
  await dir.removeEntry(item.name);

  const jsonName = sidecarName(item.name);
  let jsonRemoved = false;
  let jsonError = null;
  try {
    await dir.removeEntry(jsonName);
    jsonRemoved = true;
  } catch (error) {
    if (!error || error.name !== 'NotFoundError') jsonError = error;
  }
  return { jsonRemoved, jsonError };
}

function removeItemFromState(item) {
  state.items = state.items.filter((it) => it.id !== item.id);
  const urlIndex = objectUrls.indexOf(item.url);
  if (urlIndex !== -1) objectUrls.splice(urlIndex, 1);
  try {
    URL.revokeObjectURL(item.url);
  } catch (_) {
    /* ignore */
  }
  rebuildTags();
  renderTags();
  renderSiteOptions();
  render();
}

const DELETE_TIP = 'Удалить картинку';
const DELETE_ARMED_TIP = 'Нажми ещё раз, чтобы удалить';
let deleteWaiting = false;

function resetDeleteUi() {
  deleteWaiting = false;
  els.lbDelete.hidden = false;
  els.lbDelete.disabled = false;
  els.lbDelete.classList.remove('armed');
  els.lbDelete.setAttribute('aria-label', DELETE_TIP);
  els.lbDelete.dataset.tip = DELETE_TIP;
}

// Двойное действие при удалении: первый клик по корзине «взводит» её
// (кнопка становится сплошной красной), второй клик по корзине удаляет
// файлы. Esc сбрасывает режим.
function setDeleteWaiting(on) {
  deleteWaiting = on;
  els.lbDelete.classList.toggle('armed', on);
  els.lbDelete.setAttribute('aria-label', on ? 'Подтвердить удаление' : DELETE_TIP);
  els.lbDelete.dataset.tip = on ? DELETE_ARMED_TIP : DELETE_TIP;
}

function askDelete() {
  if (!lightboxItem) return;
  hideHoverTip();
  if (deleteWaiting) {
    confirmDelete();
    return;
  }
  setDeleteWaiting(true);
  els.lbDelete.focus();
}

function cancelDelete() {
  resetDeleteUi();
  if (!els.lightbox.hidden) els.lbDelete.focus();
}

async function confirmDelete() {
  const item = lightboxItem;
  if (!item) return;

  els.lbDelete.disabled = true;

  try {
    const allowed = await ensureWriteAccess();
    if (!allowed) {
      resetDeleteUi();
      showToast(
        'Нет разрешения на изменение папки. Откройте настройки RefApp и подтвердите доступ к папке.',
        'error'
      );
      return;
    }

    let result;
    try {
      result = await deleteItemFiles(item);
    } catch (error) {
      if (error && error.name === 'NotFoundError') {
        closeLightbox();
        await loadData();
        showToast('Файл уже отсутствует на диске — список обновлён', 'error');
        return;
      }
      throw error;
    }

    closeLightbox();
    removeItemFromState(item);

    if (result.jsonError) {
      showToast(
        'Картинка удалена, но .json удалить не удалось: ' + (result.jsonError.message || result.jsonError),
        'error'
      );
    } else if (result.jsonRemoved) {
      showToast('Удалено: ' + item.name + ' и ' + sidecarName(item.name), 'ok');
    } else {
      showToast('Удалено: ' + item.name, 'ok');
    }
  } catch (error) {
    console.error('Не удалось удалить файл:', error);
    resetDeleteUi();
    showToast('Не удалось удалить: ' + (error && error.message ? error.message : error), 'error');
  }
}

/* --------------------------- удаление выбранных ---------------------------- */

const BULK_DELETE_TIP = 'Удалить выбранные';
const BULK_DELETE_ARMED_TIP = 'Нажми ещё раз, чтобы удалить';
let bulkDeleteArmed = false;
let bulkDeleteCount = 0;
let bulkDeleting = false;

function resetBulkDelete() {
  bulkDeleteArmed = false;
  bulkDeleteCount = 0;
  if (!els.deleteSelected) return;
  els.deleteSelected.classList.remove('armed');
  els.deleteSelected.setAttribute('aria-label', BULK_DELETE_TIP);
  els.deleteSelected.dataset.tip = BULK_DELETE_TIP;
}

function armBulkDelete(count) {
  bulkDeleteArmed = true;
  bulkDeleteCount = count;
  els.deleteSelected.classList.add('armed');
  els.deleteSelected.setAttribute('aria-label', BULK_DELETE_ARMED_TIP);
  els.deleteSelected.dataset.tip = BULK_DELETE_ARMED_TIP;
}

function pluralImages(n) {
  const mod100 = Math.abs(n) % 100;
  const last = mod100 % 10;
  if (mod100 > 10 && mod100 < 20) return 'изображений';
  if (last > 1 && last < 5) return 'изображения';
  if (last === 1) return 'изображение';
  return 'изображений';
}

// Двойное действие, как у корзины в просмотре: первый клик «взводит» кнопку
// (она краснеет), второй — удаляет выбранные картинки с диска вместе с .json.
function askDeleteSelected() {
  if (bulkDeleting || !els.deleteSelected) return;
  const items = selectedItems();
  if (!items.length) {
    resetBulkDelete();
    updateSelectionButtons();
    return;
  }
  hideHoverTip();
  if (bulkDeleteArmed && bulkDeleteCount === items.length) {
    confirmDeleteSelected();
    return;
  }
  armBulkDelete(items.length);
  els.deleteSelected.focus({ preventScroll: true });
}

async function confirmDeleteSelected() {
  if (bulkDeleting) return;
  const items = selectedItems();
  if (!items.length) {
    resetBulkDelete();
    updateSelectionButtons();
    return;
  }
  bulkDeleting = true;
  if (els.deleteSelected) els.deleteSelected.disabled = true;
  try {
    const allowed = await ensureWriteAccess();
    if (!allowed) {
      resetBulkDelete();
      showToast('Нет разрешения на изменение папки. Откройте настройки RefApp и подтвердите доступ к папке.', 'error');
      return;
    }

    const removedIds = new Set();
    const failures = [];
    const jsonFailures = [];
    let deletedCount = 0;
    let missingCount = 0;

    for (const item of items) {
      try {
        const result = await deleteItemFiles(item);
        removedIds.add(item.id);
        deletedCount += 1;
        if (result.jsonError) jsonFailures.push({ item, error: result.jsonError });
      } catch (error) {
        if (error && error.name === 'NotFoundError') {
          removedIds.add(item.id);
          missingCount += 1;
        } else {
          failures.push({ item, error });
        }
      }
    }

    if (removedIds.size) {
      const removedItems = state.items.filter((it) => removedIds.has(it.id));
      state.items = state.items.filter((it) => !removedIds.has(it.id));
      for (const item of removedItems) {
        const urlIndex = objectUrls.indexOf(item.url);
        if (urlIndex !== -1) objectUrls.splice(urlIndex, 1);
        try {
          URL.revokeObjectURL(item.url);
        } catch (_) {
          /* ignore */
        }
      }
      for (const id of removedIds) selectedIds.delete(id);
      rebuildTags();
      renderTags();
      renderSiteOptions();
      render();
    }
    resetBulkDelete();
    renderSelectionToast();
    updateSelectionButtons();

    const removedTotal = deletedCount + missingCount;
    if (failures.length) {
      const first = failures[0];
      const reason = first.error && first.error.message ? first.error.message : String(first.error);
      showToast(
        (removedTotal ? 'Удалено ' + removedTotal + ' ' + pluralImages(removedTotal) + '. ' : '') +
          'Не удалось удалить ' + failures.length + ': ' + reason,
        'error'
      );
    } else if (jsonFailures.length) {
      const first = jsonFailures[0];
      const reason = first.error && first.error.message ? first.error.message : String(first.error);
      showToast(
        'Картинки удалены, но .json удалить не удалось (' + jsonFailures.length + '): ' + reason,
        'error'
      );
    } else if (removedTotal) {
      showToast('Удалено ' + removedTotal + ' ' + pluralImages(removedTotal), 'ok');
    }
  } catch (error) {
    console.error('Не удалось удалить выбранные картинки:', error);
    resetBulkDelete();
    showToast(
      'Не удалось удалить выбранные: ' + (error && error.message ? error.message : error),
      'error'
    );
  } finally {
    bulkDeleting = false;
    if (els.deleteSelected) els.deleteSelected.disabled = false;
  }
}

/* --------------------------- редактирование метаданных --------------------- */

function siteFromUrl(url) {
  try {
    return normalizeSite(new URL(url).hostname);
  } catch (_) {
    return '';
  }
}

async function writeGalleryFile(dir, name, data) {
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(data);
  } finally {
    await writable.close();
  }
}

async function uniqueFileNameInDir(dir, name) {
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const extPart = dot > 0 ? name.slice(dot) : '';
  for (let i = 1; i <= 99; i += 1) {
    const candidate = i === 1 ? name : base + '-' + i + extPart;
    try {
      await dir.getFileHandle(candidate);
    } catch (error) {
      if (error && error.name === 'NotFoundError') return candidate;
      throw error;
    }
  }
  throw new Error('Не удалось подобрать свободное имя файла');
}

async function readSidecar(dir, imageName) {
  try {
    const handle = await dir.getFileHandle(sidecarName(imageName));
    const parsed = JSON.parse(await (await handle.getFile()).text());
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch (_) {
    /* сайдкара нет */
  }
  return null;
}

async function moveItemFiles(item, targetDir, meta) {
  const sourceDir = await resolveItemDir(item);
  const newName = await uniqueFileNameInDir(targetDir, item.name);
  const newSidecar = sidecarName(newName);
  if (meta.image && typeof meta.image === 'object') meta.image.file = newName;

  const imageFile = await (await sourceDir.getFileHandle(item.name)).getFile();

  let wroteImage = false;
  let wroteJson = false;
  try {
    await writeGalleryFile(targetDir, newName, imageFile);
    wroteImage = true;
    await writeGalleryFile(targetDir, newSidecar, JSON.stringify(meta, null, 2));
    wroteJson = true;
  } catch (error) {
    if (wroteImage) {
      try {
        await targetDir.removeEntry(newName);
      } catch (_) {
        /* ignore */
      }
    }
    if (wroteJson) {
      try {
        await targetDir.removeEntry(newSidecar);
      } catch (_) {
        /* ignore */
      }
    }
    throw error;
  }

  try {
    await sourceDir.removeEntry(item.name);
  } catch (error) {
    try {
      await targetDir.removeEntry(newName);
    } catch (_) {
      /* ignore */
    }
    try {
      await targetDir.removeEntry(newSidecar);
    } catch (_) {
      /* ignore */
    }
    throw new Error('Не удалось удалить исходный файл: ' + (error && error.message ? error.message : error));
  }

  try {
    await sourceDir.removeEntry(sidecarName(item.name));
  } catch (error) {
    if (error && error.name !== 'NotFoundError') console.warn('Не удалось удалить старый .json:', error);
  }

  return { newName };
}

function buildEditForm(item) {
  els.lbEditForm.innerHTML = '';

  const makeField = (labelText, control) => {
    const wrap = document.createElement('label');
    wrap.className = 'lb-field';
    const span = document.createElement('span');
    span.className = 'lb-field-label';
    span.textContent = labelText;
    wrap.append(span, control);
    els.lbEditForm.appendChild(wrap);
    return control;
  };

  const folderSelect = document.createElement('select');
  folderSelect.className = 'lb-input';
  const folders = new Map();
  for (const it of state.items) {
    if (it.tagDir) folders.set(it.tagDir, it.folder);
    else if (!it.relDir) folders.set('', it.folder);
  }
  folders.set(item.tagDir || '', item.folder || NO_FOLDER);
  const folderOptions = Array.from(folders, ([value, label]) => ({ value, label })).sort((a, b) =>
    a.label.localeCompare(b.label, 'ru', { numeric: true, sensitivity: 'base' })
  );
  for (const opt of folderOptions) {
    const option = document.createElement('option');
    option.value = opt.value;
    option.textContent = opt.label;
    folderSelect.appendChild(option);
  }
  folderSelect.value = item.tagDir || '';
  makeField('Папка (тег)', folderSelect);

  const labelInput = document.createElement('input');
  labelInput.type = 'text';
  labelInput.className = 'lb-input';
  labelInput.value = item.label || '';
  makeField('Подпись', labelInput);

  const descInput = document.createElement('textarea');
  descInput.className = 'lb-input';
  descInput.rows = 4;
  descInput.value = item.description || '';
  makeField('Описание', descInput);

  const tagsInput = document.createElement('input');
  tagsInput.type = 'text';
  tagsInput.className = 'lb-input';
  tagsInput.placeholder = 'через запятую';
  tagsInput.value = (item.tags || []).join(', ');
  makeField('Теги', tagsInput);

  const authorInput = document.createElement('input');
  authorInput.type = 'text';
  authorInput.className = 'lb-input';
  authorInput.value = item.author || '';
  makeField('Автор', authorInput);

  const siteInput = document.createElement('input');
  siteInput.type = 'text';
  siteInput.className = 'lb-input';
  siteInput.value = item.site || '';
  makeField('Сайт', siteInput);

  const urlInput = document.createElement('input');
  urlInput.type = 'text';
  urlInput.className = 'lb-input';
  urlInput.value = item.pageUrl || '';
  makeField('Страница (URL)', urlInput);

  const titleInput = document.createElement('input');
  titleInput.type = 'text';
  titleInput.className = 'lb-input';
  titleInput.value = item.pageTitle || '';
  makeField('Заголовок', titleInput);

  return {
    folder: folderSelect,
    label: labelInput,
    description: descInput,
    tags: tagsInput,
    author: authorInput,
    site: siteInput,
    url: urlInput,
    title: titleInput,
  };
}

function leaveEditUi() {
  els.lbSave.hidden = true;
  els.lbSave.disabled = false;
  els.lbSave.textContent = 'Сохранить';
  els.lbCancelEdit.hidden = true;
  els.lbCancelEdit.disabled = false;
  els.lbEditForm.hidden = true;
  els.lbEditForm.innerHTML = '';
  if (els.lbCopyRow) els.lbCopyRow.hidden = false;
  els.lbCopy.hidden = false;
  if (els.lbIconRow) els.lbIconRow.hidden = false;
  els.lbOpen.hidden = false;
  els.lbEdit.hidden = false;
  els.lbMeta.hidden = false;
  resetDeleteUi();
}

function startEdit() {
  const item = lightboxItem;
  if (!item || editing) return;
  hideHoverTip();
  if (deleteWaiting) resetDeleteUi();
  editing = true;
  editFields = buildEditForm(item);
  if (els.lbCopyRow) els.lbCopyRow.hidden = true;
  els.lbCopy.hidden = true;
  if (els.lbIconRow) els.lbIconRow.hidden = true;
  els.lbOpen.hidden = true;
  els.lbEdit.hidden = true;
  els.lbDelete.hidden = true;
  els.lbMeta.hidden = true;
  els.lbSave.hidden = false;
  els.lbSave.disabled = false;
  els.lbSave.textContent = 'Сохранить';
  els.lbCancelEdit.hidden = false;
  els.lbCancelEdit.disabled = false;
  els.lbEditForm.hidden = false;
  try {
    editFields.label.focus({ preventScroll: true });
  } catch (_) {
    /* ignore */
  }
}

function cancelEdit() {
  if (!editing) return;
  editing = false;
  editFields = null;
  leaveEditUi();
  if (lightboxItem) renderLightboxMeta(lightboxItem);
}

async function saveEdit() {
  const item = lightboxItem;
  if (!item || !editFields || savingEdit) return;
  savingEdit = true;
  els.lbSave.disabled = true;
  els.lbCancelEdit.disabled = true;
  els.lbSave.textContent = 'Сохранение';

  try {
    const allowed = await ensureWriteAccess();
    if (!allowed) {
      throw new Error('нет разрешения на изменение папки — подтверди доступ в настройках RefApp');
    }

    const folderDir = editFields.folder.value || '';
    const selectedFolder = editFields.folder.selectedOptions[0];
    if (!selectedFolder) throw new Error('папка не выбрана');
    const folderLabel = selectedFolder.textContent.trim() || folderDir || item.folder;
    const label = editFields.label.value.trim();
    const description = editFields.description.value.trim();
    const tags = Array.from(
      new Set(
        editFields.tags.value
          .split(/[,;\n]/)
          .map((tag) => tag.trim())
          .filter(Boolean)
      )
    );
    const author = editFields.author.value.trim();
    const site = editFields.site.value.trim();
    const url = editFields.url.value.trim();
    const pageTitle = editFields.title.value.trim();

    const dir = await resolveItemDir(item);
    let meta = await readSidecar(dir, item.name);
    if (!meta) {
      meta = {
        capturedAt: item.capturedAt || new Date(item.capturedAtMs).toISOString(),
        type: item.type || 'reference',
        site: item.site,
        url: item.pageUrl,
        title: item.pageTitle,
        label: item.label,
        description: item.description,
        tags: Array.isArray(item.tags) ? item.tags.slice() : [],
        author: item.author,
      };
    }

    const setField = (key, value) => {
      if (value) meta[key] = value;
      else delete meta[key];
    };
    setField('label', label);
    setField('description', description);
    setField('author', author);
    setField('site', site);
    setField('title', pageTitle);
    setField('url', url);
    if (tags.length) meta.tags = tags;
    else delete meta.tags;

    const currentTagDir = item.tagDir || '';
    let moved = false;
    if (folderDir !== currentTagDir) {
      const targetDir = folderDir
        ? await rootHandle.getDirectoryHandle(folderDir, { create: true })
        : rootHandle;
      const result = await moveItemFiles(item, targetDir, meta);
      item.name = result.newName;
      item.relDir = folderDir;
      item.relPath = folderDir ? folderDir + '/' + result.newName : result.newName;
      item.id = item.relPath;
      item.tagDir = folderDir;
      item.folder = folderLabel || folderDir || NO_FOLDER;
      item.inbox = folderDir === INBOX_DIR;
      moved = true;
    } else {
      await writeGalleryFile(dir, sidecarName(item.name), JSON.stringify(meta, null, 2));
    }

    item.label = label || description || '';
    item.description = description;
    item.tags = tags;
    item.author = author;
    item.site = normalizeSite(site) || siteFromUrl(url);
    item.pageTitle = pageTitle;
    item.pageUrl = url;
    item.hasMeta = true;

    editing = false;
    editFields = null;
    leaveEditUi();
    els.lbName.textContent = item.name;
    els.lbImg.alt = item.label || item.name;
    renderLightboxMeta(item);

    rebuildTags();
    renderTags();
    renderSiteOptions();
    render();

    showToast(
      moved ? 'Сохранено, снимок перенесён в тег «' + item.folder + '»' : 'Изменения сохранены',
      'ok'
    );
  } catch (error) {
    console.error('Не удалось сохранить изменения:', error);
    showToast('Не удалось сохранить: ' + (error && error.message ? error.message : error), 'error');
    els.lbSave.disabled = false;
    els.lbCancelEdit.disabled = false;
    els.lbSave.textContent = 'Сохранить';
  } finally {
    savingEdit = false;
  }
}

/* -------------------------------- превью ---------------------------------- */

function renderLightboxMeta(item) {
  els.lbMeta.innerHTML = '';

  const addRow = (key, value, link) => {
    if (value === null || value === undefined || value === '') return;
    const dt = document.createElement('dt');
    dt.textContent = key;
    const dd = document.createElement('dd');
    if (link) {
      const a = document.createElement('a');
      a.href = link;
      a.target = '_blank';
      a.rel = 'noopener';
      a.textContent = String(value);
      dd.appendChild(a);
    } else {
      dd.textContent = String(value);
    }
    els.lbMeta.append(dt, dd);
  };

  addRow('Папка', item.folder);
  addRow('Дата', formatDate(item.capturedAtMs));
  addRow('Автор', item.author);
  addRow('Сайт', item.site);
  addRow('Подпись', item.label);
  addRow('Описание', item.description && item.description !== item.label ? item.description : '');
  addRow('Теги', item.tags && item.tags.length ? item.tags.join(', ') : '');
  addRow('Тип', typeLabel(item.type));
  if (item.partIndex && item.partTotal) addRow('Часть', item.partIndex + ' из ' + item.partTotal);
  addRow('Размер', formatBytes(item.size));
  if (/^https?:\/\//i.test(item.pageUrl)) addRow('Страница', item.pageUrl, item.pageUrl);
  addRow('Заголовок', item.pageTitle);
  addRow('Селектор', item.selector);
  if (item.elementStyle) {
    const styleText = Object.keys(item.elementStyle)
      .map((name) => name + ': ' + String(item.elementStyle[name]))
      .join('; ');
    if (styleText) addRow('Стили', styleText);
  }
  const noteText =
    item.note || (item.clipped ? 'элемент выше окна — сохранён видимый фрагмент' : '');
  if (noteText) addRow('Примечание', noteText);
}

function openLightbox(item) {
  hideHoverTip();
  lightboxItem = item;
  editing = false;
  editFields = null;
  leaveEditUi();
  els.lbImg.src = item.url;
  els.lbImg.alt = item.label || item.name;
  els.lbName.textContent = item.name;
  els.lbOpen.href = item.url;
  renderLightboxMeta(item);

  els.lightbox.hidden = false;
  document.body.style.overflow = 'hidden';
}

function closeLightbox() {
  els.lightbox.hidden = true;
  lightboxItem = null;
  editing = false;
  editFields = null;
  leaveEditUi();
  document.body.style.overflow = '';
  els.lbImg.removeAttribute('src');
  els.lbMeta.innerHTML = '';
  els.lbName.textContent = '';
}

/* --------------------------------- запуск --------------------------------- */

function init() {
  const savedWidth = Number(readStorage(LS_SIZE, ''));
  if (Number.isFinite(savedWidth) && savedWidth >= 140 && savedWidth <= 520) {
    state.cardWidth = savedWidth;
  }

  const savedSort = readStorage(LS_SORT, '');
  if (savedSort && SORT_OPTIONS.some((option) => option.value === savedSort)) {
    state.sort = savedSort;
  }

  const savedTag = readStorage(LS_TAG, '');
  if (savedTag) state.activeTag = savedTag;

  const savedSite = readStorage(LS_SITE, '');
  if (savedSite) state.site = savedSite;

  sortDropdown = createDropdown(els.sort.parentElement, els.sort, els.sortMenu, (value) => {
    state.sort = value;
    writeStorage(LS_SORT, state.sort);
    render();
  });
  sortDropdown.setOptions(SORT_OPTIONS, state.sort);

  siteDropdown = createDropdown(els.siteFilter.parentElement, els.siteFilter, els.siteMenu, (value) => {
    state.site = value;
    if (state.site === 'all') removeStorage(LS_SITE);
    else writeStorage(LS_SITE, state.site);
    render();
  });
  siteDropdown.setOptions([{ value: 'all', label: 'Все сайты' }], 'all');

  document.addEventListener('click', () => {
    if (openDropdown) openDropdown.close(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && openDropdown) openDropdown.close(true);
  });

  applySize();

  els.size.addEventListener('input', () => {
    state.cardWidth = Number(els.size.value);
    writeStorage(LS_SIZE, String(state.cardWidth));
    applySize();
  });

  const stepWidth = (delta) => {
    state.cardWidth = Math.max(140, Math.min(520, state.cardWidth + delta));
    writeStorage(LS_SIZE, String(state.cardWidth));
    applySize();
  };
  els.zoomOut.addEventListener('click', () => stepWidth(-40));
  els.zoomIn.addEventListener('click', () => stepWidth(40));

  const syncSearchClear = () => {
    if (els.searchClear) els.searchClear.hidden = els.search.value.length === 0;
  };
  syncSearchClear();
  if (els.searchClear) {
    els.searchClear.addEventListener('click', () => {
      els.search.value = '';
      state.query = '';
      syncSearchClear();
      render();
      els.search.focus();
    });
  }
  els.search.addEventListener('input', () => {
    state.query = els.search.value;
    syncSearchClear();
    render();
  });

  els.resetFilters.addEventListener('click', () => {
    state.activeTag = 'all';
    state.site = 'all';
    state.query = '';
    els.search.value = '';
    syncSearchClear();
    removeStorage(LS_TAG);
    removeStorage(LS_SITE);
    renderTags();
    renderSiteOptions();
    render();
  });

  els.refresh.addEventListener('click', async () => {
    els.refresh.disabled = true;
    try {
      await ensureAccess();
    } finally {
      els.refresh.disabled = false;
    }
  });

  if (els.selectAll) els.selectAll.addEventListener('click', selectAllVisible);
  if (els.clearSelectionBtn) els.clearSelectionBtn.addEventListener('click', clearSelection);
  if (els.deleteSelected) {
    attachHoverTip(els.deleteSelected, () => (bulkDeleteArmed ? BULK_DELETE_ARMED_TIP : BULK_DELETE_TIP));
    els.deleteSelected.addEventListener('click', askDeleteSelected);
  }

  els.grantAccess.addEventListener('click', onGrantClick);

  syncResetFilters();

  els.lbClose.addEventListener('click', closeLightbox);
  els.lightbox.addEventListener('click', (event) => {
    if (event.target instanceof Element && event.target.dataset && event.target.dataset.close) {
      closeLightbox();
    }
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && els.lightbox.hidden && selectedIds.size) clearSelection();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || els.lightbox.hidden) return;
    if (deleteWaiting) {
      cancelDelete();
      return;
    }
    if (editing) {
      cancelEdit();
      return;
    }
    closeLightbox();
  });
  els.lbImg.addEventListener('click', () => {
    if (lightboxItem) copyItem(lightboxItem, null);
  });
  els.lbCopy.addEventListener('click', () => {
    if (lightboxItem) copyItem(lightboxItem, null);
  });
  els.lbEdit.addEventListener('click', startEdit);
  els.lbSave.addEventListener('click', saveEdit);
  els.lbCancelEdit.addEventListener('click', cancelEdit);
  els.lbDelete.addEventListener('click', askDelete);

  for (const el of document.querySelectorAll('[data-tip]')) {
    attachHoverTip(el, () => el.dataset.tip || '');
  }

  window.addEventListener('focus', () => {
    if (Date.now() - lastLoadAt > 1500) ensureAccess();
  });
  window.addEventListener('resize', scheduleLayout);

  ensureAccess();
}

init();
