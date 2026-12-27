// RefApp — подготовка страницы к снимку всей страницы (склейка прокрутки).
// Внедряется через chrome.scripting.executeScript перед съёмкой: прячет полосу прокрутки,
// снимает «липкость» sticky-блоков, после первого кадра скрывает fixed-элементы,
// а в конце возвращает страницу в исходное состояние.

(() => {
  const FLAG = '__refAppFullPage';
  const STYLE_ID = 'refapp-fullpage-style';

  let state = null;

  function nextFrame() {
    return new Promise((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        resolve();
      };
      requestAnimationFrame(finish);
      // Страховка для фоновой/скрытой вкладки, где кадры не рисуются.
      setTimeout(finish, 120);
    });
  }

  function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function isOurs(el) {
    return Boolean(el && el.hasAttribute && el.hasAttribute('data-refapp'));
  }

  function styleOf(el) {
    const doc = el.ownerDocument || document;
    const view = doc.defaultView || window;
    return view.getComputedStyle(el);
  }

  // Обходит весь документ: не только body, но и прямых детей <html>,
  // open shadow DOM и same-origin iframe — fixed-баннер может жить в любом из них.
  function walkElements(root, visit) {
    if (!root) return;
    if (root.nodeType === 1) {
      visit(root);
      if (root.shadowRoot) walkElements(root.shadowRoot, visit);
      if (root.tagName === 'IFRAME' || root.tagName === 'FRAME') {
        try {
          const doc = root.contentDocument;
          if (doc && doc.documentElement) walkElements(doc.documentElement, visit);
        } catch (_) {
          /* cross-origin iframe — внутрь не попадём */
        }
      }
    }
    const children = root.children;
    if (!children) return;
    for (let i = 0; i < children.length; i += 1) walkElements(children[i], visit);
  }

  function docSize() {
    const docEl = document.documentElement;
    const body = document.body;
    return {
      width: Math.max(docEl.scrollWidth, body ? body.scrollWidth : 0, docEl.clientWidth),
      height: Math.max(docEl.scrollHeight, body ? body.scrollHeight : 0, docEl.clientHeight),
    };
  }

  function snapshot() {
    const size = docSize();
    return {
      x: window.scrollX,
      y: window.scrollY,
      vw: window.innerWidth,
      vh: window.innerHeight,
      dpr: window.devicePixelRatio || 1,
      width: size.width,
      height: size.height,
      url: location.href,
      title: document.title,
    };
  }

  function installStyle() {
    const old = document.getElementById(STYLE_ID);
    if (old && old.parentNode) old.parentNode.removeChild(old);
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = [
      'html { scrollbar-width: none !important; overflow-anchor: none !important; scroll-behavior: auto !important; }',
      'html::-webkit-scrollbar, body::-webkit-scrollbar { display: none !important; width: 0 !important; height: 0 !important; }',
    ].join('\n');
    (document.head || document.documentElement).appendChild(style);
    return style;
  }

  function waitVisibleImages(timeout) {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const pending = [];
    for (const img of document.images) {
      if (img.complete) continue;
      const r = img.getBoundingClientRect();
      if (r.bottom < -40 || r.top > vh + 40 || r.right < -40 || r.left > vw + 40) continue;
      pending.push(img);
    }
    if (!pending.length) return Promise.resolve();

    return new Promise((resolve) => {
      let left = pending.length;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timer = setTimeout(finish, timeout);
      const onOne = () => {
        left -= 1;
        if (left <= 0) {
          clearTimeout(timer);
          finish();
        }
      };
      for (const img of pending) {
        img.addEventListener('load', onOne, { once: true });
        img.addEventListener('error', onOne, { once: true });
      }
    });
  }

  // Убираем «липкость» sticky-блоков на время съёмки, чтобы они не прилипали к каждому кадру.
  function collectSticky() {
    const stickyPrev = [];
    walkElements(document.documentElement, (el) => {
      if (isOurs(el)) return;
      let cs;
      try {
        cs = styleOf(el);
      } catch (_) {
        return;
      }
      if (cs.display === 'none' || cs.position !== 'sticky') return;
      stickyPrev.push({
        el,
        value: el.style.getPropertyValue('position'),
        priority: el.style.getPropertyPriority('position'),
      });
    });
    return stickyPrev;
  }

  async function prepare() {
    if (state) restore();
    const origin = { x: window.scrollX, y: window.scrollY };
    const style = installStyle();
    const stickyPrev = collectSticky();
    for (const item of stickyPrev) item.el.style.setProperty('position', 'static', 'important');

    state = {
      origin,
      fixedPrev: [],
      fixedSet: new WeakSet(),
      stickyPrev,
      fixedHidden: false,
      style,
    };
    window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
    await nextFrame();
    if (document.fonts && document.fonts.ready) {
      try {
        await Promise.race([document.fonts.ready, delay(800)]);
      } catch (_) {
        /* ignore */
      }
    }
    await nextFrame();
    return snapshot();
  }

  // Быстрый проход по странице, чтобы подгрузились ленивые картинки и блоки.
  async function preload() {
    if (!state) return snapshot();
    const step = Math.max(200, Math.round(window.innerHeight * 0.85));
    let size = docSize();
    let steps = 0;
    for (let y = 0; y < size.height && steps < 40; y += step) {
      window.scrollTo({ left: 0, top: y, behavior: 'instant' });
      await nextFrame();
      await delay(60);
      size = docSize();
      steps += 1;
    }
    window.scrollTo({ left: 0, top: 0, behavior: 'instant' });
    await nextFrame();
    await waitVisibleImages(500);
    await nextFrame();
    return snapshot();
  }

  async function scrollToAndSettle(x, y) {
    window.scrollTo({ left: x, top: y, behavior: 'instant' });
    await nextFrame();
    await nextFrame();
    await waitVisibleImages(650);
    await nextFrame();
    await delay(40);
    return snapshot();
  }

  // Проход по документу: все visible fixed-элементы (включая shadow DOM и same-origin iframe)
  // скрываем через display:none — так баннер гарантированно исчезает вместе с потомками
  // (visibility:hidden могли перебить вложенные visibility:visible).
  function hideFixedPass() {
    if (!state) return 0;
    // Уже отслеживаемые элементы прячем заново при каждом проходе: страница могла
    // вернуть им display (например, scroll-обработчик баннера переписал inline-стиль).
    for (const item of state.fixedPrev) {
      try {
        item.el.style.setProperty('display', 'none', 'important');
      } catch (_) {
        /* ignore */
      }
    }
    let added = 0;
    walkElements(document.documentElement, (el) => {
      if (isOurs(el) || state.fixedSet.has(el)) return;
      let cs;
      try {
        cs = styleOf(el);
      } catch (_) {
        return;
      }
      if (cs.position !== 'fixed' || cs.display === 'none') return;
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return;

      state.fixedSet.add(el);
      state.fixedPrev.push({
        el,
        value: el.style.getPropertyValue('display'),
        priority: el.style.getPropertyPriority('display'),
      });
      try {
        el.style.setProperty('display', 'none', 'important');
      } catch (_) {
        /* ignore */
      }
      added += 1;
    });
    return added;
  }

  // Вызывается прямо перед каждым кадром, кроме первого: скрывает fixed-элементы
  // (включая появившиеся после прокрутки за время паузы), чтобы шапка/баннер не повторялись.
  async function hideFixed() {
    if (!state) return 0;
    hideFixedPass();
    await nextFrame();
    hideFixedPass();
    state.fixedHidden = true;
    await nextFrame();
    await delay(30);
    return state.fixedPrev.length;
  }

  function restore() {
    if (!state) return false;
    for (const item of state.fixedPrev) {
      try {
        if (item.value) item.el.style.setProperty('display', item.value, item.priority);
        else item.el.style.removeProperty('display');
      } catch (_) {
        /* элемент мог исчезнуть вместе с iframe */
      }
    }
    for (const item of state.stickyPrev) {
      try {
        if (item.value) item.el.style.setProperty('position', item.value, item.priority);
        else item.el.style.removeProperty('position');
      } catch (_) {
        /* ignore */
      }
    }
    if (state.style && state.style.parentNode) state.style.parentNode.removeChild(state.style);
    window.scrollTo({ left: state.origin.x, top: state.origin.y, behavior: 'instant' });
    state = null;
    return true;
  }

  window[FLAG] = {
    prepare,
    preload,
    scrollTo: scrollToAndSettle,
    hideFixed,
    restore,
    snapshot,
  };

  return 'ready';
})();
