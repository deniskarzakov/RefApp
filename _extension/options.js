// RefApp — страница настроек: выбор папки проекта и подтверждение доступа.

const folderNameEl = document.getElementById('folder-name');
const accessStateEl = document.getElementById('access-state');
const chooseBtn = document.getElementById('choose');
const confirmBtn = document.getElementById('confirm');
const shortcutsBtn = document.getElementById('shortcuts');
const msgEl = document.getElementById('msg');

let currentHandle = null;

function showMessage(text, kind = 'info') {
  msgEl.hidden = false;
  msgEl.className = 'msg' + (kind ? ' ' + kind : '');
  msgEl.textContent = text;
}

async function updateUi() {
  try {
    currentHandle = await getRootDir();
  } catch (_) {
    currentHandle = null;
  }

  if (!currentHandle) {
    folderNameEl.textContent = 'не выбрана';
    folderNameEl.className = 'value';
    accessStateEl.textContent = '—';
    accessStateEl.className = 'value';
    confirmBtn.hidden = true;
    return;
  }

  folderNameEl.textContent = currentHandle.name;
  folderNameEl.className = 'value';

  let state = 'unknown';
  try {
    state = await currentHandle.queryPermission({ mode: 'readwrite' });
  } catch (_) {
    /* ignore */
  }

  if (state === 'granted') {
    accessStateEl.textContent = 'подтверждён — можно снимать';
    accessStateEl.className = 'value ok';
    confirmBtn.hidden = true;
  } else if (state === 'prompt') {
    accessStateEl.textContent = 'нужно подтвердить';
    accessStateEl.className = 'value warn';
    confirmBtn.hidden = false;
  } else {
    accessStateEl.textContent = 'недоступен — выберите папку заново';
    accessStateEl.className = 'value warn';
    confirmBtn.hidden = true;
  }
}

chooseBtn.addEventListener('click', async () => {
  try {
    const handle = await window.showDirectoryPicker({
      id: 'refapp-root',
      mode: 'readwrite',
      startIn: 'documents',
    });
    await setRootDir(handle);
    await ensureInbox(handle);
    const targetNote =
      handle.name.toLowerCase() === 'inbox'
        ? 'снимки будут сохраняться прямо в неё.'
        : 'подпапка inbox готова.';
    showMessage('Папка «' + handle.name + '» выбрана, ' + targetNote, 'ok');
    await updateUi();
  } catch (error) {
    if (error && error.name === 'AbortError') return;
    showMessage('Не удалось выбрать папку: ' + ((error && error.message) || error), 'error');
  }
});

confirmBtn.addEventListener('click', async () => {
  if (!currentHandle) {
    showMessage('Сначала выберите папку.', 'error');
    return;
  }
  try {
    const result = await currentHandle.requestPermission({ mode: 'readwrite' });
    if (result === 'granted') showMessage('Доступ подтверждён.', 'ok');
    else showMessage('Доступ не предоставлен — расширение не сможет сохранять снимки.', 'error');
  } catch (error) {
    showMessage('Не удалось подтвердить доступ: ' + ((error && error.message) || error), 'error');
  }
  await updateUi();
});

shortcutsBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: 'chrome://extensions/shortcuts' });
});

/* ------------------------- база: экспорт и импорт -------------------------- */

const exportDbBtn = document.getElementById('export-db');
const importDbBtn = document.getElementById('import-db');
const importFileInput = document.getElementById('import-file');
const dbMsgEl = document.getElementById('db-msg');

const DB_ARCHIVE_FORMAT = 'refapp-db';
// Старые архивы (до переименования в RefApp) помечены format: "refcollector-db" —
// их тоже принимаем, чтобы импорт уже скачанных архивов продолжал работать.
const DB_ARCHIVE_FORMATS = new Set(['refapp-db', 'refcollector-db']);
const DB_ARCHIVE_VERSION = 1;
const DB_IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'bmp']);
const DB_INBOX_DIR = 'inbox';

let dbBusy = false;

function showDbMessage(text, kind = 'info') {
  dbMsgEl.hidden = false;
  dbMsgEl.className = 'msg' + (kind ? ' ' + kind : '');
  dbMsgEl.textContent = text;
}

function pad2(n) {
  return String(n).padStart(2, '0');
}

function formatDbSize(bytes) {
  if (bytes < 1024) return bytes + ' Б';
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + ' КБ';
  return (bytes / (1024 * 1024)).toFixed(1) + ' МБ';
}

async function dbCanWrite(handle) {
  try {
    if (typeof handle.queryPermission !== 'function') return true;
    let perm = await handle.queryPermission({ mode: 'readwrite' });
    if (perm === 'granted') return true;
    if (perm === 'prompt' && typeof handle.requestPermission === 'function') {
      try {
        perm = await handle.requestPermission({ mode: 'readwrite' });
      } catch (_) {
        /* ignore */
      }
    }
    return perm === 'granted';
  } catch (_) {
    return true;
  }
}

async function ensureDbAccess() {
  let root = null;
  try {
    root = await getRootDir();
  } catch (_) {
    root = null;
  }
  if (!root) {
    showDbMessage('Сначала выберите папку проекта в блоке «Папка» выше.', 'error');
    return null;
  }
  if (root.name && root.name.toLowerCase() === DB_INBOX_DIR) {
    showDbMessage('Сейчас выбрана папка inbox — для экспорта и импорта выберите корень проекта с тегами.', 'error');
    return null;
  }
  const allowed = await dbCanWrite(root);
  if (!allowed) {
    showDbMessage('Нужно подтвердить доступ к папке «' + root.name + '» — нажмите «Подтвердить доступ» выше.', 'error');
    return null;
  }
  return root;
}

/* ------------------------------ ZIP: запись ------------------------------- */

const DB_CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function dbCrc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i += 1) crc = DB_CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

// ZIP без сжатия (store), имена в UTF-8 — тот же формат, что у архива
// выбранных картинок в галерее.
function buildDbZip(entries) {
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
    const crc = dbCrc32(data);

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
    cd.setUint32(42, offset, true);
    central.push(new Uint8Array(cd.buffer), nameBytes);

    offset += 30 + nameBytes.length + data.length;
  }

  let centralSize = 0;
  for (const part of central) centralSize += part.length;
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, centralSize, true);
  end.setUint32(16, offset, true);

  return new Blob([...parts, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

/* ------------------------------ ZIP: чтение ------------------------------- */

function dbReadU64(view, offset) {
  const lo = view.getUint32(offset, true);
  const hi = view.getUint32(offset + 4, true);
  return hi * 4294967296 + lo;
}

// Ищем конец центрального каталога (EOCD): сначала в последних 64 КБ
// (там может лежать комментарий архива), а если не нашли — по всему файлу:
// некоторые архиваторы дописывают что-то после ZIP.
function dbFindEocd(bytes, view) {
  const length = bytes.length;
  const tailStart = Math.max(0, length - 22 - 65535);
  const scan = (from, to) => {
    for (let i = from; i >= to; i -= 1) {
      if (bytes[i] !== 0x50 || bytes[i + 1] !== 0x4b || bytes[i + 2] !== 0x05 || bytes[i + 3] !== 0x06) continue;
      const cdSize = view.getUint32(i + 12, true);
      const cdOffset = view.getUint32(i + 16, true);
      const commentLen = view.getUint16(i + 20, true);
      if (i + 22 + commentLen > length) continue;
      if (cdSize !== 0xffffffff && cdOffset !== 0xffffffff && cdOffset + cdSize > length) continue;
      return i;
    }
    return -1;
  };
  const inTail = scan(length - 22, tailStart);
  if (inTail >= 0) return inTail;
  if (length <= 512 * 1024 * 1024) return scan(tailStart - 1, 0);
  return -1;
}

function dbDescribeBadZip(bytes) {
  const starts = (...sig) => sig.every((v, i) => bytes[i] === v);
  if (starts(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c)) {
    return 'это архив 7Z, а не ZIP — распакуйте его и заархивируйте папки тегов в ZIP';
  }
  if (starts(0x52, 0x61, 0x72, 0x21)) {
    return 'это архив RAR, а не ZIP — распакуйте его и заархивируйте папки тегов в ZIP';
  }
  if (starts(0x1f, 0x8b)) {
    return 'это GZIP-файл, а не ZIP-архив';
  }
  if (starts(0x50, 0x4b, 0x03, 0x04) || starts(0x50, 0x4b, 0x05, 0x06) || starts(0x50, 0x4b, 0x07, 0x08)) {
    return 'ZIP-архив повреждён или скачан не до конца — дождитесь окончания загрузки (или пересоздайте архив) и попробуйте снова';
  }
  return 'выбранный файл не является ZIP-архивом или повреждён';
}

async function readDbZipEntries(bytes) {
  if (!bytes || bytes.length < 22) throw new Error('файл слишком маленький для ZIP-архива');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = dbFindEocd(bytes, view);
  if (eocd < 0) throw new Error(dbDescribeBadZip(bytes));

  let totalEntries = view.getUint16(eocd + 10, true);
  let cdSize = view.getUint32(eocd + 12, true);
  let cdOffset = view.getUint32(eocd + 16, true);

  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    // ZIP64: локатор ZIP64 EOCD лежит прямо перед обычным EOCD (20 байт).
    const locator = eocd - 20;
    if (locator >= 0 && view.getUint32(locator, true) === 0x07064b50) {
      const z64Offset = dbReadU64(view, locator + 8);
      if (z64Offset + 56 <= bytes.length && view.getUint32(z64Offset, true) === 0x06064b50) {
        totalEntries = dbReadU64(view, z64Offset + 32);
        cdSize = dbReadU64(view, z64Offset + 40);
        cdOffset = dbReadU64(view, z64Offset + 48);
      }
    }
    if (cdSize === 0xffffffff || cdOffset === 0xffffffff || !Number.isSafeInteger(totalEntries) || !Number.isSafeInteger(cdOffset + cdSize)) {
      throw new Error('ZIP64-архив повреждён или слишком большой');
    }
  }
  if (cdOffset + cdSize > bytes.length) throw new Error('оглавление ZIP-архива повреждено');

  const decoder = new TextDecoder('utf-8');
  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries; i += 1) {
    if (pos + 46 > bytes.length || view.getUint32(pos, true) !== 0x02014b50) {
      throw new Error('оглавление ZIP-архива повреждено');
    }
    const method = view.getUint16(pos + 10, true);
    const crcExpected = view.getUint32(pos + 16, true);
    let compSize = view.getUint32(pos + 20, true);
    let uncompSize = view.getUint32(pos + 24, true);
    const nameLen = view.getUint16(pos + 28, true);
    const extraLen = view.getUint16(pos + 30, true);
    const commentLen = view.getUint16(pos + 32, true);
    let localOffset = view.getUint32(pos + 42, true);
    const nameStart = pos + 46;
    if (nameStart + nameLen > bytes.length) throw new Error('оглавление ZIP-архива повреждено');
    const name = decoder.decode(bytes.subarray(nameStart, nameStart + nameLen));

    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      // ZIP64-расширение: поля идут в порядке uncompressed, compressed, local header offset.
      let ep = nameStart + nameLen;
      const extraEnd = Math.min(ep + extraLen, bytes.length);
      while (ep + 4 <= extraEnd) {
        const id = view.getUint16(ep, true);
        const size = view.getUint16(ep + 2, true);
        if (id === 0x0001) {
          let q = ep + 4;
          const qEnd = Math.min(q + size, extraEnd);
          if (uncompSize === 0xffffffff && q + 8 <= qEnd) { uncompSize = dbReadU64(view, q); q += 8; }
          if (compSize === 0xffffffff && q + 8 <= qEnd) { compSize = dbReadU64(view, q); q += 8; }
          if (localOffset === 0xffffffff && q + 8 <= qEnd) { localOffset = dbReadU64(view, q); q += 8; }
          break;
        }
        ep += 4 + size;
      }
    }
    pos = nameStart + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue;
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== 0x04034b50) {
      throw new Error('заголовок файла «' + name + '» не найден');
    }
    const localNameLen = view.getUint16(localOffset + 26, true);
    const localExtraLen = view.getUint16(localOffset + 28, true);
    const dataStart = localOffset + 30 + localNameLen + localExtraLen;
    const dataEnd = dataStart + compSize;
    if (dataEnd > bytes.length) throw new Error('файл «' + name + '» обрезан');

    const raw = bytes.subarray(dataStart, dataEnd);
    let data;
    if (method === 0) {
      data = raw.slice();
    } else if (method === 8) {
      if (typeof DecompressionStream !== 'function') {
        throw new Error('браузер не умеет распаковывать сжатые ZIP-файлы');
      }
      try {
        const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
        data = new Uint8Array(await new Response(stream).arrayBuffer());
      } catch (_) {
        throw new Error('не удалось распаковать «' + name + '»');
      }
    } else {
      throw new Error('файл «' + name + '» сжат неподдерживаемым способом (' + method + ')');
    }
    if (data.length !== uncompSize) throw new Error('размер файла «' + name + '» не совпал');
    if (dbCrc32(data) !== crcExpected) throw new Error('контрольная сумма файла «' + name + '» не совпала');
    entries.push({ name, data });
  }
  return entries;
}

/* --------------------------- вспомогательные ФС --------------------------- */

async function dbFileHandleIfExists(dir, name) {
  try {
    return await dir.getFileHandle(name);
  } catch (error) {
    if (error && error.name === 'NotFoundError') return null;
    throw error;
  }
}

async function readDbBytes(handle) {
  const file = await handle.getFile();
  return new Uint8Array(await file.arrayBuffer());
}

async function writeDbFile(dir, name, data) {
  const handle = await dir.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(data);
  } finally {
    await writable.close();
  }
}

function dbBaseAndExt(name) {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return { base: name, ext: '' };
  return { base: name.slice(0, dot), ext: name.slice(dot) };
}

function dbIsImageName(name) {
  const dot = name.lastIndexOf('.');
  return dot > 0 && DB_IMAGE_EXTS.has(name.slice(dot + 1).toLowerCase());
}

/* ------------------------------- экспорт ---------------------------------- */

async function collectExportTag(tagDirHandle) {
  const tag = {
    dir: tagDirHandle.name,
    name: tagDirHandle.name,
    tagJson: null,
    files: [],
    images: [],
  };

  const tagJsonHandle = await dbFileHandleIfExists(tagDirHandle, 'tag.json');
  if (tagJsonHandle) {
    const bytes = await readDbBytes(tagJsonHandle);
    tag.tagJson = bytes;
    try {
      const parsed = JSON.parse(new TextDecoder().decode(bytes));
      const name = parsed && (parsed.name || parsed.title || parsed.label);
      if (typeof name === 'string' && name.trim()) tag.name = name.trim();
    } catch (_) {
      /* некорректный tag.json перенесём как есть */
    }
  }

  async function walk(dir, relPrefix) {
    const entries = [];
    for await (const entry of dir.values()) entries.push(entry);
    entries.sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue;
      if (entry.kind === 'directory') {
        await walk(entry, relPrefix ? relPrefix + '/' + entry.name : entry.name);
        continue;
      }
      if (entry.kind !== 'file') continue;
      if (relPrefix === '' && entry.name === 'tag.json') continue;
      if (!dbIsImageName(entry.name)) continue;
      const rel = relPrefix ? relPrefix + '/' + entry.name : entry.name;
      tag.files.push({ rel, bytes: await readDbBytes(entry) });
      tag.images.push(rel);
      const { base } = dbBaseAndExt(entry.name);
      const sidecar = await dbFileHandleIfExists(dir, base + '.json');
      if (sidecar) {
        const sidecarRel = (relPrefix ? relPrefix + '/' : '') + base + '.json';
        tag.files.push({ rel: sidecarRel, bytes: await readDbBytes(sidecar) });
      }
    }
  }

  await walk(tagDirHandle, '');
  return tag;
}

async function exportDatabase() {
  if (dbBusy) return;
  dbBusy = true;
  exportDbBtn.disabled = true;
  importDbBtn.disabled = true;
  const prevLabel = exportDbBtn.textContent;
  exportDbBtn.textContent = 'Собираю архив';
  try {
    const root = await ensureDbAccess();
    if (!root) return;
    showDbMessage('Собираю архив базы…', 'info');

    const top = [];
    for await (const entry of root.values()) top.push(entry);
    top.sort((a, b) => a.name.localeCompare(b.name, 'ru'));

    const tags = [];
    for (const entry of top) {
      if (entry.kind !== 'directory') continue;
      if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
      if (entry.name.toLowerCase() === DB_INBOX_DIR) continue;
      const tag = await collectExportTag(entry);
      if (!tag.images.length) continue;
      tags.push(tag);
    }

    const totalImages = tags.reduce((sum, tag) => sum + tag.images.length, 0);
    if (!totalImages) {
      showDbMessage(
        'В базе пока нет изображений в тегах — экспортировать нечего. Снимки из inbox в архив не попадают.',
        'error'
      );
      return;
    }

    const manifest = {
      format: DB_ARCHIVE_FORMAT,
      version: DB_ARCHIVE_VERSION,
      exportedAt: new Date().toISOString(),
      generator: 'RefApp',
      tags: tags.map((tag) => ({ dir: tag.dir, name: tag.name, images: tag.images })),
    };
    const encoder = new TextEncoder();
    const zipEntries = [{ name: 'manifest.json', data: encoder.encode(JSON.stringify(manifest, null, 2)) }];
    for (const tag of tags) {
      const prefix = tag.dir + '/';
      if (tag.tagJson) zipEntries.push({ name: prefix + 'tag.json', data: tag.tagJson });
      for (const file of tag.files) zipEntries.push({ name: prefix + file.rel, data: file.bytes });
    }

    const zipBlob = buildDbZip(zipEntries);
    const d = new Date();
    let appVersion = '';
    try {
      appVersion = chrome.runtime.getManifest().version || '';
    } catch (_) {
      appVersion = '';
    }
    const fileName =
      'refapp_pictografica_ru_' +
      (appVersion || '0') +
      '_' +
      d.getFullYear() +
      pad2(d.getMonth() + 1) +
      pad2(d.getDate()) +
      '_' +
      pad2(d.getHours()) +
      pad2(d.getMinutes()) +
      pad2(d.getSeconds()) +
      '.zip';
    const url = URL.createObjectURL(zipBlob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 60000);

    showDbMessage(
      'Экспортировано: ' + totalImages + ' изобр. в ' + tags.length + ' тегах → ' + fileName + ' (' + formatDbSize(zipBlob.size) + ').',
      'ok'
    );
  } catch (error) {
    console.error('Не удалось экспортировать базу:', error);
    showDbMessage('Не удалось экспортировать базу: ' + ((error && error.message) || error), 'error');
  } finally {
    exportDbBtn.textContent = prevLabel;
    exportDbBtn.disabled = false;
    importDbBtn.disabled = false;
    dbBusy = false;
  }
}

/* ------------------------------- импорт ----------------------------------- */

function safeArchivePath(rawName) {
  const name = String(rawName || '').replace(/\\/g, '/');
  if (!name || name.startsWith('/') || /^[a-zA-Z]:/.test(name)) return null;
  if (/[\x00-\x1f]/.test(name)) return null;
  const parts = name.split('/').filter((part) => part !== '' && part !== '.');
  if (!parts.length) return null;
  for (const part of parts) {
    if (part === '..') return null;
    if (/[<>:"|?*]/.test(part)) return null;
    if (part.endsWith('.') || part.endsWith(' ')) return null;
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(part)) return null;
  }
  return parts.join('/');
}

async function parseBaseArchive(bytes) {
  const rawEntries = await readDbZipEntries(bytes);
  const decoder = new TextDecoder('utf-8');
  const files = new Map();
  for (const entry of rawEntries) {
    const path = safeArchivePath(entry.name);
    if (path === null) throw new Error('архив содержит недопустимый путь: «' + entry.name + '»');
    const parts = path.split('/');
    if (parts[0] === '__MACOSX' || parts.some((part) => part.startsWith('.'))) continue;
    files.set(path, entry.data);
  }

  const manifestBytes = files.get('manifest.json');
  if (!manifestBytes) throw new Error('это не архив базы RefApp: в архиве нет manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(decoder.decode(manifestBytes));
  } catch (_) {
    throw new Error('manifest.json в архиве повреждён');
  }
  if (!manifest || !DB_ARCHIVE_FORMATS.has(manifest.format)) {
    throw new Error('это не архив базы RefApp: неверный формат manifest.json');
  }
  if (Number(manifest.version) > DB_ARCHIVE_VERSION) {
    throw new Error('архив создан более новой версией расширения — обновите RefApp');
  }

  const tags = new Map();
  for (const [path, data] of files) {
    if (path === 'manifest.json') continue;
    const parts = path.split('/');
    if (parts.length < 2) continue;
    const dir = parts[0];
    const lower = dir.toLowerCase();
    if (lower === DB_INBOX_DIR || dir.startsWith('_') || dir.startsWith('.')) continue;
    if (!tags.has(dir)) tags.set(dir, { dir, name: dir, tagJson: null, images: [] });
    const tag = tags.get(dir);
    const rel = parts.slice(1).join('/');
    if (rel === 'tag.json' && parts.length === 2) {
      tag.tagJson = data;
      try {
        const parsed = JSON.parse(decoder.decode(data));
        const name = parsed && (parsed.name || parsed.title || parsed.label);
        if (typeof name === 'string' && name.trim()) tag.name = name.trim();
      } catch (_) {
        /* некорректный tag.json — не критично */
      }
      continue;
    }
    if (!dbIsImageName(rel)) continue;
    const relParts = rel.split('/');
    const fileName = relParts[relParts.length - 1];
    const { base } = dbBaseAndExt(fileName);
    const sidecarRel = relParts.slice(0, -1).concat(base + '.json').join('/');
    const sidecarBytes = files.get(dir + '/' + sidecarRel) || null;
    tag.images.push({ rel, bytes: data, sidecarBytes });
  }

  const tagList = Array.from(tags.values()).filter((tag) => tag.images.length > 0);
  if (!tagList.length) throw new Error('в архиве нет изображений для импорта');
  const totalImages = tagList.reduce((sum, tag) => sum + tag.images.length, 0);
  return { tagList, totalImages };
}

async function listExistingTagDirs(root) {
  const tags = [];
  for await (const entry of root.values()) {
    if (entry.kind !== 'directory') continue;
    const lower = entry.name.toLowerCase();
    if (entry.name.startsWith('_') || entry.name.startsWith('.')) continue;
    if (lower === DB_INBOX_DIR) continue;
    let name = entry.name;
    const tagJsonHandle = await dbFileHandleIfExists(entry, 'tag.json');
    if (tagJsonHandle) {
      try {
        const parsed = JSON.parse(await (await tagJsonHandle.getFile()).text());
        const n = parsed && (parsed.name || parsed.title || parsed.label);
        if (typeof n === 'string' && n.trim()) name = n.trim();
      } catch (_) {
        /* ignore */
      }
    }
    tags.push({ dir: entry.name, name, handle: entry });
  }
  return tags;
}

async function ensureArchiveSubdir(tagHandle, relDir) {
  let dir = tagHandle;
  if (!relDir) return dir;
  for (const part of relDir.split('/')) {
    dir = await dir.getDirectoryHandle(part, { create: true });
  }
  return dir;
}

async function pickUniqueImageName(dir, fileName) {
  const { base, ext } = dbBaseAndExt(fileName);
  for (let i = 1; i <= 999; i += 1) {
    const candidate = i === 1 ? fileName : base + '-' + i + ext;
    const sidecar = dbBaseAndExt(candidate).base + '.json';
    if (!(await dbFileHandleIfExists(dir, candidate)) && !(await dbFileHandleIfExists(dir, sidecar))) {
      return candidate;
    }
  }
  throw new Error('не удалось подобрать свободное имя для «' + fileName + '»');
}

async function importDatabaseFile(file) {
  if (dbBusy) return;
  dbBusy = true;
  exportDbBtn.disabled = true;
  importDbBtn.disabled = true;
  const prevLabel = importDbBtn.textContent;
  importDbBtn.textContent = 'Импортирую';
  try {
    if (/\.crdownload$/i.test(file.name)) {
      showDbMessage('Файл «' + file.name + '» ещё скачивается — дождитесь окончания загрузки и выберите готовый .zip.', 'error');
      return;
    }
    const root = await ensureDbAccess();
    if (!root) return;
    showDbMessage('Читаю архив «' + file.name + '»…', 'info');

    const bytes = new Uint8Array(await file.arrayBuffer());
    const { tagList, totalImages } = await parseBaseArchive(bytes);

    const existing = await listExistingTagDirs(root);
    const stats = { images: 0, conflicts: 0, created: 0, merged: 0 };
    const usedDirs = new Set();
    const encoder = new TextEncoder();

    for (const tag of tagList) {
      const dirLower = tag.dir.toLowerCase();
      const nameLower = tag.name.toLowerCase();
      let match = existing.find((ex) => ex.dir.toLowerCase() === dirLower && !usedDirs.has(ex.dir.toLowerCase()));
      if (!match) {
        match = existing.find((ex) => ex.name.toLowerCase() === nameLower && !usedDirs.has(ex.dir.toLowerCase()));
      }

      let targetDir;
      let targetHandle;
      let isNew = false;
      if (match) {
        targetDir = match.dir;
        targetHandle = match.handle;
        stats.merged += 1;
      } else {
        targetDir = tag.dir;
        targetHandle = await root.getDirectoryHandle(targetDir, { create: true });
        isNew = true;
        stats.created += 1;
        existing.push({ dir: targetDir, name: tag.name, handle: targetHandle });
      }
      usedDirs.add(targetDir.toLowerCase());

      const existingTagJson = await dbFileHandleIfExists(targetHandle, 'tag.json');
      if (tag.tagJson && (isNew || !existingTagJson)) {
        await writeDbFile(targetHandle, 'tag.json', tag.tagJson);
      }

      for (const image of tag.images) {
        const relParts = image.rel.split('/');
        const fileName = relParts.pop();
        const subHandle = await ensureArchiveSubdir(targetHandle, relParts.join('/'));
        const newName = await pickUniqueImageName(subHandle, fileName);
        if (newName !== fileName) stats.conflicts += 1;
        await writeDbFile(subHandle, newName, image.bytes);
        if (image.sidecarBytes) {
          let sidecarBytes = image.sidecarBytes;
          try {
            const parsed = JSON.parse(new TextDecoder().decode(image.sidecarBytes));
            if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
              if (!parsed.image || typeof parsed.image !== 'object') parsed.image = {};
              parsed.image.file = newName;
              sidecarBytes = encoder.encode(JSON.stringify(parsed, null, 2));
            }
          } catch (_) {
            /* некорректный JSON перенесём как есть */
          }
          await writeDbFile(subHandle, dbBaseAndExt(newName).base + '.json', sidecarBytes);
        }
        stats.images += 1;
      }
    }

    let summary = 'Импортировано: ' + stats.images + ' изобр.';
    if (stats.created) summary += ', новых тегов: ' + stats.created;
    if (stats.merged) summary += ', пополнено тегов: ' + stats.merged;
    if (stats.conflicts) summary += ', переименовано файлов: ' + stats.conflicts;
    summary += '. Обнови вкладку галереи или открой её заново — теги появятся.';
    showDbMessage(summary, 'ok');
  } catch (error) {
    console.error('Не удалось импортировать архив:', error);
    showDbMessage('Не удалось импортировать архив: ' + ((error && error.message) || error), 'error');
  } finally {
    // Поле очищаем только после чтения файла: пока идёт импорт, выбранный File
    // остаётся привязанным к полю — так его данные гарантированно доступны.
    if (importFileInput) importFileInput.value = '';
    importDbBtn.textContent = prevLabel;
    importDbBtn.disabled = false;
    exportDbBtn.disabled = false;
    dbBusy = false;
  }
}

if (exportDbBtn) exportDbBtn.addEventListener('click', () => exportDatabase());
if (importDbBtn && importFileInput) {
  importDbBtn.addEventListener('click', () => {
    if (dbBusy) return;
    importFileInput.value = '';
    importFileInput.click();
  });
  importFileInput.addEventListener('change', () => {
    const file = importFileInput.files && importFileInput.files[0];
    if (file) importDatabaseFile(file);
  });
}

/* ------------------------------ MCP-доступ -------------------------------- */

const mcpMsgEl = document.getElementById('mcp-msg');

function showMcpMessage(text, kind = 'info') {
  if (!mcpMsgEl) return;
  mcpMsgEl.hidden = false;
  mcpMsgEl.className = 'msg' + (kind ? ' ' + kind : '');
  mcpMsgEl.textContent = text;
}

async function copyTextToClipboard(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {
    /* перейдём к запасному способу */
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.left = '-9999px';
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  } catch (_) {
    return false;
  }
}

document.querySelectorAll('.copy-btn[data-copy]').forEach((btn) => {
  btn.addEventListener('click', async () => {
    const target = document.getElementById(btn.dataset.copy);
    if (!target) return;
    const ok = await copyTextToClipboard(target.textContent);
    if (ok) {
      const prevLabel = btn.textContent;
      btn.textContent = 'Скопировано';
      setTimeout(() => {
        btn.textContent = prevLabel;
      }, 1500);
      showMcpMessage('Фрагмент скопирован. Вставьте его в файл настроек клиента и перезапустите клиент.', 'ok');
    } else {
      showMcpMessage('Не удалось скопировать — выделите текст фрагмента и скопируйте вручную.', 'error');
    }
  });
});

/* ------------------- съёмка элемента: стили в JSON ------------------------ */

const saveStylesCheckbox = document.getElementById('save-styles');
const stylesMsgEl = document.getElementById('styles-msg');

function showStylesMessage(text, kind = 'info') {
  if (!stylesMsgEl) return;
  stylesMsgEl.hidden = false;
  stylesMsgEl.className = 'msg' + (kind ? ' ' + kind : '');
  stylesMsgEl.textContent = text;
}

async function loadSaveStylesSetting() {
  if (!saveStylesCheckbox) return;
  try {
    const { saveElementStyles } = await chrome.storage.local.get('saveElementStyles');
    saveStylesCheckbox.checked = Boolean(saveElementStyles);
  } catch (_) {
    /* ignore */
  }
}

if (saveStylesCheckbox) {
  saveStylesCheckbox.addEventListener('change', () => {
    const enabled = saveStylesCheckbox.checked;
    chrome.storage.local
      .set({ saveElementStyles: enabled })
      .then(() => {
        showStylesMessage(
          enabled
            ? 'Готово: для новых снимков элемента в JSON будет добавляться блок style.'
            : 'Готово: стили больше не сохраняются, JSON останется прежним.',
          'ok'
        );
      })
      .catch(() => showStylesMessage('Не удалось сохранить настройку — попробуйте ещё раз.', 'error'));
  });
}

loadSaveStylesSetting();

updateUi();
