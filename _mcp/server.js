'use strict';

/**
 * RefApp MCP — локальный MCP-сервер только для чтения библиотеки референсов.
 *
 * Запускается клиентом (Codex и др.) по stdio: клиент пишет JSON-RPC строки в stdin,
 * сервер отвечает JSON-строками в stdout. Ничего наружу не открывает, файлы библиотеки
 * не изменяет. Корень библиотеки: REFAPP_ROOT или папка уровнем выше _mcp.
 */

const fs = require('fs');
const path = require('path');

const ROOT = process.env.REFAPP_ROOT
  ? path.resolve(process.env.REFAPP_ROOT)
  : path.resolve(__dirname, '..');

const IMG_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.avif', '.bmp']);
const MAX_IMAGE_BYTES = 8 * 1024 * 1024; // больше не отдаём как картинку — только метаданные

function log(...args) {
  process.stderr.write('[refapp-mcp] ' + args.join(' ') + '\n');
}

function isSkippedDir(name) {
  return name.startsWith('_') || name.startsWith('.');
}

function toPosix(p) {
  return p.split(path.sep).join('/');
}

function normSite(site) {
  return String(site || '').toLowerCase().replace(/^www\./, '');
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    return null;
  }
}

function tagDisplayName(folder) {
  const tj = readJson(path.join(ROOT, folder, 'tag.json'));
  if (tj && typeof tj.name === 'string' && tj.name.trim()) return tj.name.trim();
  return folder;
}

function listDirs(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return [];
  }
  return entries.filter((e) => e.isDirectory() && !isSkippedDir(e.name)).map((e) => e.name);
}

function collectImages(dir, out) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return;
  }
  for (const e of entries) {
    if (e.isDirectory()) {
      if (!isSkippedDir(e.name)) collectImages(path.join(dir, e.name), out);
    } else if (IMG_EXT.has(path.extname(e.name).toLowerCase())) {
      out.push(path.join(dir, e.name));
    }
  }
}

/** Собрать все записи библиотеки. Небольшая папка — читаем заново на каждый запрос. */
function scanLibrary() {
  const records = [];
  const tags = [];

  for (const folder of listDirs(ROOT)) {
    const absDir = path.join(ROOT, folder);
    const images = [];
    collectImages(absDir, images);
    if (!images.length) continue;

    const isInbox = folder === 'inbox';
    const tag = isInbox ? 'Не разобрано' : tagDisplayName(folder);
    tags.push({ folder, tag, count: images.length, inbox: isInbox });

    for (const abs of images) {
      const rel = toPosix(path.relative(ROOT, abs));
      const jsonPath = abs.replace(/\.[^.]+$/, '.json');
      const meta = readJson(jsonPath) || {};
      const stat = fs.statSync(abs);

      const el = meta.element || {};
      records.push({
        file: rel,
        folder,
        tag,
        inbox: isInbox,
        site: normSite(meta.site || ''),
        url: meta.url || '',
        title: meta.title || '',
        label: meta.label || '',
        description: meta.description || '',
        tags: Array.isArray(meta.tags) ? meta.tags : [],
        author: meta.author || '',
        type: meta.type || '',
        capturedAt: meta.capturedAt || stat.mtime.toISOString(),
        width: (meta.image && meta.image.width) || null,
        height: (meta.image && meta.image.height) || null,
        bytes: stat.size,
        selector: el.selector || '',
        elementText: el.text || '',
      });
    }
  }

  return { records, tags };
}

function haystack(r) {
  return [
    r.file,
    r.folder,
    r.tag,
    r.site,
    r.url,
    r.title,
    r.label,
    r.description,
    r.tags.join(' '),
    r.author,
    r.type,
    r.selector,
  ]
    .join('\n')
    .toLowerCase();
}

function clip(s, n) {
  s = String(s == null ? '' : s);
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// ---------- инструменты ----------

function toolListTags() {
  const { records, tags } = scanLibrary();
  const lines = [];
  lines.push(`Корень библиотеки: ${ROOT}`);
  lines.push(`Всего снимков: ${records.length}`);
  lines.push('');
  for (const t of tags.sort((a, b) => a.tag.localeCompare(b.tag, 'ru'))) {
    const shown = t.inbox ? `${t.tag} (папка inbox, неразобранные)` : `${t.tag} (папка ${t.folder})`;
    lines.push(`- ${shown}: ${t.count}`);
  }
  return lines.join('\n');
}

function toolSearchRefs(args) {
  const { records } = scanLibrary();
  const q = String(args.query || '').trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];
  const site = args.site ? normSite(args.site) : '';
  const tag = args.tag ? String(args.tag).toLowerCase() : '';
  const type = args.type ? String(args.type).toLowerCase() : '';
  const limit = Math.min(Math.max(parseInt(args.limit, 10) || 20, 1), 50);

  let matched = records.filter((r) => {
    if (site && r.site !== site) return false;
    if (tag && r.folder.toLowerCase() !== tag && r.tag.toLowerCase() !== tag) return false;
    if (type && r.type.toLowerCase() !== type) return false;
    if (!tokens.length) return true;
    const h = haystack(r);
    return tokens.every((t) => h.includes(t));
  });

  matched.sort((a, b) => String(b.capturedAt).localeCompare(String(a.capturedAt)));
  const total = matched.length;
  matched = matched.slice(0, limit);

  const out = [];
  out.push(`Найдено: ${total}${total > limit ? `, показаны первые ${limit}` : ''}`);
  for (const r of matched) {
    out.push('');
    out.push(`- file: ${r.file}`);
    out.push(`  тег: ${r.tag} | сайт: ${r.site || '—'} | тип: ${r.type || '—'} | ${r.width || '?'}×${r.height || '?'} | ${r.capturedAt}`);
    if (r.label) out.push(`  подпись: ${clip(r.label, 160)}`);
    if (r.description) out.push(`  описание: ${clip(r.description, 240)}`);
    if (r.tags.length) out.push(`  теги: ${r.tags.join(', ')}`);
    if (r.url) out.push(`  страница: ${r.url}`);
  }
  if (matched.length) {
    out.push('');
    out.push('Чтобы получить картинку и метаданные целиком, вызови get_ref с параметром file.');
  }
  return out.join('\n');
}

function resolveInRoot(rel) {
  const norm = String(rel).replace(/\\/g, '/').replace(/^\/+/, '');
  const abs = path.resolve(ROOT, norm);
  const rootPrefix = path.resolve(ROOT) + path.sep;
  if (abs !== path.resolve(ROOT) && !abs.startsWith(rootPrefix)) return null;
  return abs;
}

function toolGetRef(args) {
  const rel = args.file;
  if (!rel) return { isError: true, text: 'Нужен параметр file — путь из выдачи search_refs или list_tags (например, banner/20250101-120000_example-com_element.png).' };

  const abs = resolveInRoot(rel);
  if (!abs) return { isError: true, text: 'Файл вне корня библиотеки.' };
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) return { isError: true, text: `Файл не найден: ${rel}` };
  if (!IMG_EXT.has(path.extname(abs).toLowerCase())) return { isError: true, text: `Это не изображение: ${rel}` };

  const normRel = toPosix(path.relative(ROOT, abs));
  const metaPath = abs.replace(/\.[^.]+$/, '.json');
  const meta = readJson(metaPath);
  const stat = fs.statSync(abs);
  const topFolder = normRel.split('/')[0] || '';
  const tag = topFolder === 'inbox' ? 'Не разобрано' : tagDisplayName(topFolder);

  const info = [];
  info.push(`file: ${normRel}`);
  info.push(`тег: ${tag} (папка ${topFolder})`);
  info.push(`размер: ${stat.size} байт, изменён: ${stat.mtime.toISOString()}`);
  if (meta) {
    info.push(`метаданные (.json): ${JSON.stringify(meta, null, 2)}`);
  } else {
    info.push('Рядом нет .json с метаданными (добавлено вручную).');
  }

  const result = { isError: false, text: info.join('\n'), image: null, note: '' };
  if (args.include_image === false) {
    result.note = '\nКартинка не запрошена (include_image: false).';
    return result;
  }
  if (stat.size > MAX_IMAGE_BYTES) {
    result.note = `\nКартинка больше ${MAX_IMAGE_BYTES} байт и не приложена — откройте файл по пути ${abs}.`;
    return result;
  }
  const ext = path.extname(abs).toLowerCase();
  const mime = ext === '.jpg' || ext === '.jpeg' ? 'image/jpeg' : ext === '.webp' ? 'image/webp' : ext === '.gif' ? 'image/gif' : ext === '.avif' ? 'image/avif' : ext === '.bmp' ? 'image/bmp' : 'image/png';
  result.image = { mime, data: fs.readFileSync(abs).toString('base64') };
  return result;
}

const TOOLS = [
  {
    name: 'list_tags',
    description:
      'Показать теги (папки) библиотеки референсов RefApp со счётчиками снимков. Только чтение. Начните с этого, чтобы узнать, какие теги есть.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
    run: () => ({ isError: false, text: toolListTags() }),
  },
  {
    name: 'search_refs',
    description:
      'Поиск референсов в библиотеке RefApp по имени файла, тегу, сайту, подписи, описанию, тегам, автору, заголовку страницы, URL и селектору. Все слова запроса должны найтись. Возвращает список файлов с краткой выжимкой метаданных; картинку получайте через get_ref.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Слова поиска (например: "карточка товара цена бейдж" или домен сайта)' },
        tag: { type: 'string', description: 'Ограничить папкой-тегом: имя папки или отображаемое имя (например, banner или Баннер)' },
        site: { type: 'string', description: 'Ограничить сайтом (например, example.com; www. не важен)' },
        type: { type: 'string', description: 'Тип снимка: element, region, viewport, fullpage, fullpage_crop, fullpage_part' },
        limit: { type: 'integer', description: 'Сколько результатов вернуть (1–50, по умолчанию 20)' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: (args) => ({ isError: false, text: toolSearchRefs(args || {}) }),
  },
  {
    name: 'get_ref',
    description:
      'Получить один референс: полные метаданные из .json и саму картинку. Параметр file — путь относительно корня библиотеки, как в выдаче search_refs.',
    inputSchema: {
      type: 'object',
      properties: {
        file: { type: 'string', description: 'Путь к снимку относительно корня библиотеки, например banner/20250101-120000_example-com_element.png' },
        include_image: { type: 'boolean', description: 'Приложить картинку (по умолчанию true)' },
      },
      required: ['file'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
    run: (args) => toolGetRef(args || {}),
  },
];

const SERVER_INFO = { name: 'refapp-mcp', version: '0.1.0' };
const PROTOCOL_FALLBACK = '2025-06-18';

function handleRequest(msg) {
  const { id, method, params } = msg;

  if (method === 'initialize') {
    const requested = params && params.protocolVersion;
    return {
      protocolVersion: typeof requested === 'string' && requested ? requested : PROTOCOL_FALLBACK,
      capabilities: { tools: { listChanged: false } },
      serverInfo: SERVER_INFO,
      instructions:
        'Локальная библиотека визуальных референсов RefApp (только чтение). Инструменты: list_tags — теги и счётчики; search_refs — поиск по метаданным; get_ref — метаданные и картинка одного снимка. Путь file в get_ref берите из выдачи search_refs.',
    };
  }

  if (method === 'ping') return {};

  if (method === 'tools/list') {
    return {
      tools: TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations })),
    };
  }

  if (method === 'tools/call') {
    const name = params && params.name;
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) {
      return { content: [{ type: 'text', text: `Неизвестный инструмент: ${name}` }], isError: true };
    }
    try {
      const r = tool.run((params && params.arguments) || {});
      const content = [{ type: 'text', text: r.text + (r.note || '') }];
      if (r.image) content.push({ type: 'image', data: r.image.data, mimeType: r.image.mime });
      return { content, isError: !!r.isError };
    } catch (e) {
      log('tool error', name, e && e.stack ? e.stack : String(e));
      return { content: [{ type: 'text', text: `Ошибка инструмента ${name}: ${e && e.message ? e.message : String(e)}` }], isError: true };
    }
  }

  return { __error: { code: -32601, message: `Method not found: ${method}` } };
}

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

let buffer = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf('\n')) >= 0) {
    const line = buffer.slice(0, idx).trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;

    let msg;
    try {
      msg = JSON.parse(line);
    } catch (e) {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      continue;
    }

    const isNotification = msg.id === undefined || msg.id === null;
    if (isNotification) continue; // notifications/initialized и прочие без ответа

    try {
      const result = handleRequest(msg);
      if (result && result.__error) {
        send({ jsonrpc: '2.0', id: msg.id, error: result.__error });
      } else {
        send({ jsonrpc: '2.0', id: msg.id, result });
      }
    } catch (e) {
      log('fatal', e && e.stack ? e.stack : String(e));
      send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: 'Internal error' } });
    }
  }
});

process.stdin.on('end', () => process.exit(0));
log('started, root =', ROOT);
