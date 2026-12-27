// RefApp — выделение прямоугольной области на странице.
// Внедряется через chrome.scripting.executeScript по кнопке или горячей клавише.
// Зажми кнопку мыши и протяни рамку; Esc — отмена. Повторный запуск выключает режим.
// События перехватываются на window в фазе capture, а элементы рамки не принимают
// события мыши (pointer-events: none) — поэтому страница не видит клики и открытые
// меню/выпадающие списки не закрываются во время выделения.

(() => {
  const FLAG = '__refAppRegion';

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

  const host = document.documentElement || document.body;
  if (!host) return 'failed';

  const sel = document.createElement('div');
  sel.setAttribute('data-refapp', 'region-box');
  sel.style.cssText = [
    'position:fixed',
    'z-index:2147483647',
    'pointer-events:none',
    'border:2px solid #2563eb',
    'background:rgba(37,99,235,0.10)',
    'box-shadow:0 0 0 9999px rgba(15,23,42,0.30)',
    'box-sizing:border-box',
    'border-radius:1px',
    'display:none',
  ].join(';');

  const sizeTag = document.createElement('div');
  sizeTag.setAttribute('data-refapp', 'region-size');
  sizeTag.style.cssText = [
    'position:fixed',
    'z-index:2147483647',
    'pointer-events:none',
    'background:#111827',
    'color:#ffffff',
    'font:12px/1.35 system-ui,-apple-system,Segoe UI,Arial,sans-serif',
    'padding:4px 8px',
    'border-radius:4px',
    'white-space:nowrap',
    'box-shadow:0 2px 10px rgba(0,0,0,0.28)',
    'display:none',
  ].join(';');

  const hint = document.createElement('div');
  hint.setAttribute('data-refapp', 'region-hint');
  hint.style.cssText = [
    'position:fixed',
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
  ].join(';');
  hint.textContent = 'Выделите область мышью · Esc — отмена';

  const cursorStyle = document.createElement('style');
  cursorStyle.setAttribute('data-refapp', 'region-cursor');
  cursorStyle.textContent = 'html, html * { cursor: crosshair !important; }';

  (document.head || host).appendChild(cursorStyle);
  host.appendChild(sel);
  host.appendChild(sizeTag);
  host.appendChild(hint);

  let finished = false;
  let dragging = false;
  let startX = 0;
  let startY = 0;
  let finishTimer = null;

  function clamp(value, lo, hi) {
    return Math.max(lo, Math.min(hi, value));
  }

  function rectFrom(x, y) {
    const cx = clamp(x, 0, window.innerWidth);
    const cy = clamp(y, 0, window.innerHeight);
    return {
      x: Math.min(startX, cx),
      y: Math.min(startY, cy),
      width: Math.abs(cx - startX),
      height: Math.abs(cy - startY),
    };
  }

  function paint(rect) {
    sel.style.display = 'block';
    sel.style.left = rect.x + 'px';
    sel.style.top = rect.y + 'px';
    sel.style.width = Math.max(1, rect.width) + 'px';
    sel.style.height = Math.max(1, rect.height) + 'px';

    sizeTag.textContent = Math.max(1, Math.round(rect.width)) + ' × ' + Math.max(1, Math.round(rect.height));
    sizeTag.style.display = 'block';

    const tagW = sizeTag.offsetWidth;
    const tagH = sizeTag.offsetHeight;
    const left = clamp(rect.x, 4, Math.max(4, window.innerWidth - tagW - 4));
    let top = rect.y - tagH - 6;
    if (top < 4) top = clamp(rect.y + rect.height + 6, 4, Math.max(4, window.innerHeight - tagH - 4));
    sizeTag.style.left = left + 'px';
    sizeTag.style.top = top + 'px';
  }

  function hideSelection() {
    sel.style.display = 'none';
    sizeTag.style.display = 'none';
  }

  function hideVisuals() {
    sel.style.display = 'none';
    sizeTag.style.display = 'none';
    hint.style.display = 'none';
  }

  function swallow(event, preventDefault) {
    if (event.target instanceof Element && event.target.hasAttribute('data-refapp')) {
      return;
    }
    if (preventDefault) event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  function onPointerBlock(event) {
    swallow(event, false);
  }

  function onDown(event) {
    if (finished || event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    dragging = true;
    startX = clamp(event.clientX, 0, window.innerWidth);
    startY = clamp(event.clientY, 0, window.innerHeight);
    paint(rectFrom(startX, startY));
  }

  function onMove(event) {
    if (finished) return;
    if (!dragging) {
      swallow(event, false);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
    paint(rectFrom(event.clientX, event.clientY));
  }

  function onUp(event) {
    if (finished || !dragging) return;
    dragging = false;
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();

    const rect = rectFrom(event.clientX, event.clientY);
    if (rect.width < 5 || rect.height < 5) {
      // Слишком маленькая рамка — не считаем за выделение, пробуем ещё раз.
      hideSelection();
      return;
    }

    const payload = {
      url: location.href,
      title: document.title,
      viewport: { width: window.innerWidth, height: window.innerHeight, dpr: window.devicePixelRatio || 1 },
      scroll: { x: Math.round(window.scrollX), y: Math.round(window.scrollY) },
      rect: {
        x: Math.round(rect.x * 100) / 100,
        y: Math.round(rect.y * 100) / 100,
        width: Math.round(rect.width * 100) / 100,
        height: Math.round(rect.height * 100) / 100,
      },
    };

    // Прячем рамку и подсказки сразу, но перехват событий оставляем ещё на мгновение,
    // чтобы сопровождающий click после mouseup не дошёл до страницы (иначе меню закроется).
    hideVisuals();
    clearTimeout(finishTimer);
    finishTimer = setTimeout(() => {
      finishTimer = null;
      if (finished) return;
      teardown();
      sendRuntimeMessage({ type: 'region-picked', payload });
    }, 50);
  }

  function onKeyDown(event) {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      cancel();
      return;
    }
    swallow(event, false);
  }

  function blockClick(event) {
    swallow(event, true);
  }

  function blockWheel(event) {
    event.preventDefault();
    event.stopPropagation();
    event.stopImmediatePropagation();
  }

  function blockDrag(event) {
    swallow(event, true);
  }

  function teardown() {
    if (finished) return;
    finished = true;
    clearTimeout(finishTimer);
    finishTimer = null;
    window.removeEventListener('pointerdown', onPointerBlock, true);
    window.removeEventListener('pointerup', onPointerBlock, true);
    window.removeEventListener('pointermove', onPointerBlock, true);
    window.removeEventListener('pointerover', onPointerBlock, true);
    window.removeEventListener('pointerout', onPointerBlock, true);
    window.removeEventListener('pointerenter', onPointerBlock, true);
    window.removeEventListener('pointerleave', onPointerBlock, true);
    window.removeEventListener('mouseover', onPointerBlock, true);
    window.removeEventListener('mouseout', onPointerBlock, true);
    window.removeEventListener('mouseenter', onPointerBlock, true);
    window.removeEventListener('mouseleave', onPointerBlock, true);
    window.removeEventListener('mousedown', onDown, true);
    window.removeEventListener('mousemove', onMove, true);
    window.removeEventListener('mouseup', onUp, true);
    window.removeEventListener('click', blockClick, true);
    window.removeEventListener('dblclick', blockClick, true);
    window.removeEventListener('auxclick', blockClick, true);
    window.removeEventListener('contextmenu', blockDrag, true);
    window.removeEventListener('wheel', blockWheel, true);
    window.removeEventListener('keydown', onKeyDown, true);
    window.removeEventListener('dragstart', blockDrag, true);
    cursorStyle.remove();
    sel.remove();
    sizeTag.remove();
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

  window[FLAG] = { cancel };

  window.addEventListener('pointerdown', onPointerBlock, true);
  window.addEventListener('pointerup', onPointerBlock, true);
  window.addEventListener('pointermove', onPointerBlock, true);
  window.addEventListener('pointerover', onPointerBlock, true);
  window.addEventListener('pointerout', onPointerBlock, true);
  window.addEventListener('pointerenter', onPointerBlock, true);
  window.addEventListener('pointerleave', onPointerBlock, true);
  window.addEventListener('mouseover', onPointerBlock, true);
  window.addEventListener('mouseout', onPointerBlock, true);
  window.addEventListener('mouseenter', onPointerBlock, true);
  window.addEventListener('mouseleave', onPointerBlock, true);
  window.addEventListener('mousedown', onDown, true);
  window.addEventListener('mousemove', onMove, true);
  window.addEventListener('mouseup', onUp, true);
  window.addEventListener('click', blockClick, true);
  window.addEventListener('dblclick', blockClick, true);
  window.addEventListener('auxclick', blockClick, true);
  window.addEventListener('contextmenu', blockDrag, true);
  window.addEventListener('wheel', blockWheel, { capture: true, passive: false });
  window.addEventListener('keydown', onKeyDown, true);
  window.addEventListener('dragstart', blockDrag, true);

  return 'started';
})();
