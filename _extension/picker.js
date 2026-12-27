// RefApp — выбор элемента на странице.
// Внедряется через chrome.scripting.executeScript по кнопке или горячей клавише.
// Колесо мыши или ↑ / ↓ — подняться к родительскому блоку или вернуться к вложенному,
// Enter — снять выбранное, Esc — отмена. Повторный запуск режима выключает его.

(() => {
  const FLAG = '__refAppPicker';

  // После перезагрузки расширения старый контент-скрипт остаётся в странице,
  // но chrome.runtime становится undefined. Шлём сообщение только если контекст
  // расширения ещё жив, и не даём упасть синхронной ошибке.
  function sendRuntimeMessage(message) {
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime || !chrome.runtime.id) return;
      const result = chrome.runtime.sendMessage(message);
      if (result && typeof result.catch === 'function') result.catch(() => {});
    } catch (_) {
      /* контекст расширения недоступен */
    }
  }

  if (window[FLAG] && typeof window[FLAG].cancel === 'function') {
    window[FLAG].cancel();
    return 'cancelled';
  }

  // Настройка «Сохранять ключевые стили элемента в JSON» (Настройки → Съёмка элемента).
  // По умолчанию выключена; читаем один раз при запуске режима выбора элемента.
  let saveStyles = false;
  try {
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local) {
      const pending = chrome.storage.local.get('saveElementStyles');
      if (pending && typeof pending.then === 'function') {
        pending
          .then((value) => {
            saveStyles = Boolean(value && value.saveElementStyles);
          })
          .catch(() => {});
      }
    }
  } catch (_) {
    /* контекст расширения недоступен */
  }

  const host = document.documentElement || document.body;
  if (!host) return 'failed';

  // Нативный <dialog>, открытый через showModal(), живёт в top layer браузера и рисуется
  // выше любых z-index. Popover с popover="manual" тоже попадает в top layer: показанный
  // позже диалога, он оказывается над ним. Если Popover API недоступен — работаем как
  // раньше, через z-index.
  const supportsPopover =
    typeof HTMLElement !== 'undefined' &&
    typeof HTMLElement.prototype.showPopover === 'function' &&
    typeof HTMLElement.prototype.hidePopover === 'function';

  function makeNode(kind, styles) {
    const el = document.createElement('div');
    el.setAttribute('data-refapp', kind);
    if (supportsPopover) el.setAttribute('popover', 'manual');
    el.style.cssText = styles.join(';');
    return el;
  }

  function showNode(el) {
    if (!el) return;
    if (supportsPopover) {
      try {
        if (!el.matches(':popover-open')) el.showPopover();
      } catch (_) {
        /* top layer недоступен — покажем обычным слоем */
      }
    }
    el.style.display = 'block';
  }

  // inset/margin/border/padding сбрасывают стили popover по умолчанию (UA):
  // иначе браузер добавит рамку и отступы и растянет элемент через inset:0/margin:auto.
  const box = makeNode('box', [
    'position:fixed',
    'inset:auto',
    'margin:0',
    'padding:0',
    'pointer-events:none',
    'z-index:2147483647',
    'border:2px solid #2563eb',
    'background:rgba(37,99,235,0.10)',
    'border-radius:3px',
    'box-sizing:border-box',
    'display:none',
  ]);

  const tag = makeNode('label', [
    'position:fixed',
    'inset:auto',
    'margin:0',
    'border:0',
    'pointer-events:none',
    'z-index:2147483647',
    'background:#111827',
    'color:#ffffff',
    'font:12px/1.35 system-ui,-apple-system,Segoe UI,Arial,sans-serif',
    'padding:4px 8px',
    'border-radius:4px',
    'max-width:420px',
    'white-space:nowrap',
    'overflow:hidden',
    'text-overflow:ellipsis',
    'box-shadow:0 2px 10px rgba(0,0,0,0.28)',
    'display:none',
  ]);

  const hint = makeNode('hint', [
    'position:fixed',
    'inset:auto',
    'margin:0',
    'border:0',
    'overflow:visible',
    'top:10px',
    'left:50%',
    'transform:translateX(-50%)',
    'z-index:2147483647',
    'pointer-events:none',
    'background:#111827',
    'color:#ffffff',
    'font:12px/1.35 system-ui,-apple-system,Segoe UI,Arial,sans-serif',
    'padding:6px 12px',
    'border-radius:999px',
    'max-width:92vw',
    'text-align:center',
    'box-shadow:0 4px 16px rgba(0,0,0,0.28)',
  ]);
  hint.textContent = 'Колесо мыши или ↑ / ↓ — изменить блок · Enter — снять · Esc — отмена';

  host.appendChild(box);
  host.appendChild(tag);
  host.appendChild(hint);
  // В top layer подсказку нужно показать сразу через Popover API,
  // иначе закрытый popover останется скрытым.
  showNode(hint);

  let chain = [];
  let index = 0;
  let locked = false;
  let finished = false;
  let lastStepAt = 0;

  function currentEl() {
    return chain[index] || null;
  }

  function clamp(value, lo, hi) {
    return Math.max(lo, Math.min(hi, value));
  }

  function normalize(text) {
    return String(text || '').replace(/\s+/g, ' ').trim();
  }

  function escapeClass(name) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(name);
    return String(name).replace(/[^a-zA-Z0-9_-]/g, '\\$&');
  }

  function cssPath(el) {
    if (!(el instanceof Element)) return '';

    if (el.id) {
      const byId = '#' + escapeClass(el.id);
      try {
        if (document.querySelectorAll(byId).length === 1) return byId;
      } catch (_) {
        /* ignore */
      }
    }

    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && node !== document.documentElement) {
      if (node.id) {
        parts.unshift('#' + escapeClass(node.id));
        break;
      }
      let part = node.tagName.toLowerCase();
      const classes = Array.from(node.classList || [])
        .filter((c) => c && !c.startsWith('hover'))
        .slice(0, 2);
      if (classes.length) part += '.' + classes.map(escapeClass).join('.');
      const parent = node.parentElement;
      if (parent) {
        const siblings = Array.from(parent.children).filter((c) => c.tagName === node.tagName);
        if (siblings.length > 1) part += ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')';
      }
      parts.unshift(part);
      if (parts.length >= 7) break;
      node = parent;
    }
    return parts.join(' > ');
  }

  function shortName(el) {
    let name = el.tagName.toLowerCase();
    if (el.id) name += '#' + el.id;
    const classes = Array.from(el.classList || []).slice(0, 2);
    if (classes.length) name += '.' + classes.join('.');
    return name;
  }

  function describe(el) {
    const rect = el.getBoundingClientRect();
    let raw = '';
    const heading = el.querySelector('h1, h2, h3, h4, h5, [role="heading"]');
    if (heading) raw = heading.innerText || heading.textContent || '';
    if (!raw && el.getAttribute) raw = el.getAttribute('aria-label') || '';
    if (!raw) {
      const img = el.querySelector('img[alt]');
      if (img) raw = img.getAttribute('alt') || '';
    }
    if (!raw) raw = el.innerText || el.textContent || '';

    let text = normalize(raw);
    if (text.length > 72) text = text.slice(0, 69) + '…';
    const dims = Math.round(rect.width) + '×' + Math.round(rect.height);

    return {
      label: text,
      info: (text ? text + ' · ' : '') + '<' + shortName(el) + '> ' + dims,
    };
  }

  function clipValue(value, max) {
    const s = String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
  }

  // Краткая сводка вычисленных стилей элемента для JSON (блок element.style):
  // только ключевые свойства, без HTML-разметки и полного CSS.
  function styleSummary(el) {
    let cs;
    try {
      cs = getComputedStyle(el);
    } catch (_) {
      return null;
    }
    if (!cs) return null;

    const out = {};
    const put = (name, value, max = 120) => {
      const v = clipValue(value, max);
      if (v) out[name] = v;
    };
    const display = cs.display || '';
    put('display', display);
    if (display.includes('flex')) put('flex-direction', cs.flexDirection);
    if (display.includes('grid') && cs.gridTemplateColumns && cs.gridTemplateColumns !== 'none') {
      put('grid-template-columns', cs.gridTemplateColumns, 160);
    }
    put('font-family', cs.fontFamily, 160);
    put('font-size', cs.fontSize);
    put('font-weight', cs.fontWeight);
    if (cs.lineHeight && cs.lineHeight !== 'normal') put('line-height', cs.lineHeight);
    if (cs.letterSpacing && cs.letterSpacing !== 'normal') put('letter-spacing', cs.letterSpacing);
    put('color', cs.color);
    if (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') {
      put('background-color', cs.backgroundColor);
    }
    if (cs.borderRadius && cs.borderRadius !== '0px' && cs.borderRadius !== '0px 0px 0px 0px') {
      put('border-radius', cs.borderRadius);
    }
    if (cs.padding && cs.padding !== '0px' && cs.padding !== '0px 0px 0px 0px') put('padding', cs.padding);
    if (cs.gap && cs.gap !== 'normal' && cs.gap !== '0px') put('gap', cs.gap);
    return Object.keys(out).length ? out : null;
  }

  function place(el) {
    const r = el.getBoundingClientRect();

    showNode(box);
    box.style.left = r.left + 'px';
    box.style.top = r.top + 'px';
    box.style.width = Math.max(1, r.width) + 'px';
    box.style.height = Math.max(1, r.height) + 'px';

    const d = describe(el);
    tag.textContent = d.info;
    showNode(tag);

    const tagW = tag.offsetWidth;
    const tagH = tag.offsetHeight;
    const left = clamp(r.left, 4, Math.max(4, window.innerWidth - tagW - 4));
    let top = r.top - tagH - 6;
    if (top < 4) top = clamp(r.bottom + 6, 4, Math.max(4, window.innerHeight - tagH - 4));
    tag.style.left = left + 'px';
    tag.style.top = top + 'px';
  }

  function resetTo(target) {
    chain = [target];
    index = 0;
    locked = false;
    place(target);
  }

  function onMove(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.hasAttribute('data-refapp')) return;

    const cur = currentEl();
    if (locked && cur && cur.isConnected && (cur === target || cur.contains(target))) {
      // Мы «поднялись» к контейнеру: пока курсор внутри него, выбор не сбрасываем.
      return;
    }
    if (!locked && cur === target) return;
    resetTo(target);
  }

  function onScrollOrResize() {
    const cur = currentEl();
    if (cur && cur.isConnected) place(cur);
  }

  // Ближайший открытый модальный <dialog> (top layer). Для него подъём по родителям
  // должен останавливаться: его DOM-родители — это уже страница за модалкой.
  function modalBoundary(el) {
    if (!(el instanceof Element) || typeof el.closest !== 'function') return null;
    try {
      return el.closest('dialog:modal');
    } catch (_) {
      return null;
    }
  }

  function climbUp() {
    const cur = currentEl();
    if (!cur) return;
    if (index < chain.length - 1) {
      index++;
    } else {
      const parent = cur.parentElement;
      if (!parent || parent === document.documentElement) return;
      // Не поднимаемся выше модального диалога: вышли бы на элементы страницы за ним.
      const modal = modalBoundary(cur);
      if (modal && !modal.contains(parent)) return;
      chain.push(parent);
      index = chain.length - 1;
    }
    locked = index > 0;
    place(currentEl());
  }

  function climbDown() {
    if (index <= 0) return;
    index--;
    locked = index > 0;
    place(currentEl());
  }

  function onWheel(event) {
    if (finished) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    if (!currentEl()) {
      const target = event.target;
      if (target instanceof Element && !target.hasAttribute('data-refapp')) resetTo(target);
    }

    // На тачпадах события приходят очередями — не перескакиваем через несколько уровней.
    const now = performance.now();
    if (now - lastStepAt < 140) return;
    lastStepAt = now;

    if (event.deltaY < 0) climbUp();
    else if (event.deltaY > 0) climbDown();
  }

  function swallow(event, preventDefault = true) {
    if (event.target instanceof Element && event.target.hasAttribute('data-refapp')) {
      return;
    }
    if (preventDefault) event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  // Блокируем события на window в фазе capture, чтобы обработчики страницы
  // (закрытие меню по клику/pointerdown, клик-аут и т. п.) не срабатывали раньше нас.
  function stopOnly(event) {
    swallow(event, false);
  }

  function onMouseBlock(event) {
    swallow(event, true);
  }

  function teardown() {
    if (finished) return;
    finished = true;
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('click', onClick, true);
    window.removeEventListener('pointerdown', stopOnly, true);
    window.removeEventListener('pointerup', stopOnly, true);
    window.removeEventListener('mousedown', onMouseBlock, true);
    window.removeEventListener('mouseup', onMouseBlock, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('wheel', onWheel, true);
    window.removeEventListener('scroll', onScrollOrResize, true);
    window.removeEventListener('resize', onScrollOrResize, true);
    box.remove();
    tag.remove();
    hint.remove();
    try {
      delete window[FLAG];
    } catch (_) {
      window[FLAG] = undefined;
    }
  }

  function cancel() {
    if (finished) return;
    teardown();
    sendRuntimeMessage({ type: 'pick-cancelled' });
  }

  function commit(el) {
    if (finished || !el || !el.isConnected) return;
    teardown();

    const rect = el.getBoundingClientRect();
    const vw0 = window.innerWidth;
    const vh0 = window.innerHeight;
    // Если элемент уже целиком в окне (например, открытое меню), не прокручиваем
    // страницу: прокрутка может закрыть меню до снимка.
    const fullyVisible =
      rect.left >= -0.5 && rect.top >= -0.5 && rect.right <= vw0 + 0.5 && rect.bottom <= vh0 + 0.5;
    if (!fullyVisible) {
      const tooLarge = rect.height > vh0 * 0.92 || rect.width > vw0 * 0.98;
      try {
        el.scrollIntoView({ block: tooLarge ? 'start' : 'center', inline: 'center', behavior: 'instant' });
      } catch (_) {
        try {
          el.scrollIntoView();
        } catch (__) {
          /* ignore */
        }
      }
    }

    setTimeout(() => {
      try {
        const r = el.getBoundingClientRect();
        const vw = window.innerWidth;
        const vh = window.innerHeight;
        const clipped = r.left < -1 || r.top < -1 || r.right > vw + 1 || r.bottom > vh + 1;
        const text = normalize(el.innerText || el.textContent || '').slice(0, 300);
        const d = describe(el);

        const payload = {
          url: location.href,
          title: document.title,
          viewport: { width: vw, height: vh, dpr: window.devicePixelRatio || 1 },
          scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
          element: {
            selector: cssPath(el),
            tag: el.tagName.toLowerCase(),
            id: el.id || '',
            classes: Array.from(el.classList || []).slice(0, 8),
            label: d.label || el.tagName.toLowerCase(),
            text,
            rect: {
              x: Math.round(r.left * 100) / 100,
              y: Math.round(r.top * 100) / 100,
              width: Math.round(r.width * 100) / 100,
              height: Math.round(r.height * 100) / 100,
            },
          },
          clipped,
        };

        if (saveStyles) {
          const style = styleSummary(el);
          if (style) payload.element.style = style;
        }

        sendRuntimeMessage({ type: 'element-picked', payload });
      } catch (_) {
        sendRuntimeMessage({ type: 'pick-cancelled' });
      }
    }, 320);
  }

  function onClick(event) {
    swallow(event);
    const fallback =
      event.target instanceof Element && !event.target.hasAttribute('data-refapp')
        ? event.target
        : null;
    const chosen = currentEl() || fallback;
    if (!chosen || !chosen.isConnected) return;
    commit(chosen);
  }

  function onKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      teardown();
      sendRuntimeMessage({ type: 'pick-cancelled' });
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      climbUp();
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      climbDown();
      return;
    }
    if (event.key === 'Enter') {
      const cur = currentEl();
      if (cur) {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        commit(cur);
      }
    }
  }

  window[FLAG] = { cancel };

  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('click', onClick, true);
  window.addEventListener('pointerdown', stopOnly, true);
  window.addEventListener('pointerup', stopOnly, true);
  window.addEventListener('mousedown', onMouseBlock, true);
  window.addEventListener('mouseup', onMouseBlock, true);
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('wheel', onWheel, { capture: true, passive: false });
  window.addEventListener('scroll', onScrollOrResize, true);
  window.addEventListener('resize', onScrollOrResize, true);

  return 'started';
})();
