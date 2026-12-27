// RefApp — окно расширения.

const statusEl = document.getElementById('status');
const pickBtn = document.getElementById('pick');
const regionBtn = document.getElementById('region');
const viewportBtn = document.getElementById('viewport');
const fullpageBtn = document.getElementById('fullpage');
const slicedBtn = document.getElementById('sliced');
const delaySelect = document.getElementById('delay');
const delayBtn = document.getElementById('delay-btn');
const delayMenu = document.getElementById('delay-menu');
const delayDropdown = document.getElementById('delay-dropdown');
const optionsBtn = document.getElementById('open-options');

function showStatus(message, kind) {
  statusEl.hidden = false;
  statusEl.className = 'status' + (kind ? ' ' + kind : '');
  statusEl.textContent = message;
}

async function refreshFolder() {
  let root = null;
  try {
    root = await getRootDir();
  } catch (_) {
    root = null;
  }

  if (!root) {
    showStatus('Папка не выбрана. Откройте «Настройки» и выберите папку проекта.', 'warn');
    return false;
  }

  let state = 'unknown';
  try {
    state = await root.queryPermission({ mode: 'readwrite' });
  } catch (_) {
    /* ignore */
  }

  if (state === 'granted') return true;

  showStatus('Папка «' + root.name + '»: подтвердите доступ в «Настройках».', 'warn');
  return false;
}

async function send(message) {
  try {
    const response = await chrome.runtime.sendMessage(message);
    if (!response || !response.ok) {
      showStatus((response && response.error) || 'Не удалось выполнить действие.', 'error');
      return false;
    }
    return true;
  } catch (error) {
    showStatus('Ошибка: ' + ((error && error.message) || error), 'error');
    return false;
  }
}

function getDelaySec() {
  if (!delaySelect) return 0;
  const value = Number(delaySelect.value);
  return Number.isFinite(value) && value > 0 ? Math.min(10, Math.round(value)) : 0;
}

/* ------------------------ выпадающий список задержки ---------------------- */

// Тот же вид и управление, что у выпадающих списков в галерее.
let delayDropdownApi = null;

function createDropdown(root, button, menu, onChange) {
  let options = [];
  let value = '';
  let isOpen = false;

  const api = { open, close, isOpen: () => isOpen, getValue: () => value, setOptions, setValue };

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
    if (returnFocus) button.focus({ preventScroll: true });
  }

  function open() {
    if (isOpen) return;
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

  document.addEventListener('click', () => {
    if (delayDropdownApi && delayDropdownApi.isOpen()) delayDropdownApi.close(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && delayDropdownApi && delayDropdownApi.isOpen()) delayDropdownApi.close(true);
  });

  return api;
}

function initDelayDropdown() {
  if (!delayBtn || !delayMenu || !delayDropdown || !delaySelect) return;
  const options = Array.from(delaySelect.options).map((o) => ({ value: o.value, label: o.textContent.trim() }));
  delayDropdownApi = createDropdown(delayDropdown, delayBtn, delayMenu, (nextValue) => {
    if (!delaySelect) return;
    delaySelect.value = nextValue;
    delaySelect.dispatchEvent(new Event('change'));
  });
  delayDropdownApi.setOptions(options, delaySelect.value || '0');
}

// Обычные команды: без задержки ждём ответ, чтобы показать ошибку в окне;
// с задержкой — сразу закрываем окно, чтобы успеть открыть меню на странице.
function runCommand(type, button) {
  const delaySec = getDelaySec();
  button.disabled = true;
  if (delaySec > 0) {
    chrome.runtime.sendMessage({ type, delaySec }).catch(() => {});
    window.close();
    return;
  }
  send({ type })
    .then((ok) => {
      if (ok) window.close();
    })
    .finally(() => {
      button.disabled = false;
    });
}

// Длительные съёмки (вся страница / нарезка) всегда закрывают окно сразу,
// прогресс и обратный отсчёт видны на значке расширения.
function runLongCommand(type, button) {
  const delaySec = getDelaySec();
  button.disabled = true;
  chrome.runtime.sendMessage({ type, delaySec }).catch(() => {});
  window.close();
}

pickBtn.addEventListener('click', () => runCommand('start-pick', pickBtn));
regionBtn.addEventListener('click', () => runCommand('pick-region', regionBtn));
viewportBtn.addEventListener('click', () => runCommand('pick-viewport', viewportBtn));
fullpageBtn.addEventListener('click', () => runLongCommand('capture-fullpage', fullpageBtn));
slicedBtn.addEventListener('click', () => runLongCommand('capture-sliced', slicedBtn));

async function loadDelaySetting() {
  if (!delaySelect) return;
  try {
    const { delaySec } = await chrome.storage.local.get('delaySec');
    const value = String(Number(delaySec) || 0);
    if (Array.from(delaySelect.options).some((o) => o.value === value)) {
      delaySelect.value = value;
      if (delayDropdownApi) delayDropdownApi.setValue(value, false);
    }
  } catch (_) {
    /* ignore */
  }
}

if (delaySelect) {
  delaySelect.addEventListener('change', () => {
    try {
      chrome.storage.local.set({ delaySec: getDelaySec() }).catch(() => {});
    } catch (_) {
      /* ignore */
    }
  });
}

optionsBtn.addEventListener('click', () => {
  chrome.runtime.openOptionsPage();
  window.close();
});

document.getElementById('open-gallery').addEventListener('click', () => {
  chrome.tabs.create({ url: chrome.runtime.getURL('gallery.html') });
  window.close();
});

// Показываем реально назначенные горячие клавиши: Chrome разрешает автоматически
// назначить не больше четырёх, остальные могли остаться без клавиши.
async function refreshShortcutLabels() {
  try {
    if (!chrome.commands || typeof chrome.commands.getAll !== 'function') return;
    const commands = await chrome.commands.getAll();
    const byName = new Map(commands.map((c) => [c.name, c.shortcut || '']));
    for (const el of document.querySelectorAll('.key[data-command]')) {
      const shortcut = byName.get(el.dataset.command);
      if (shortcut === undefined) continue;
      if (shortcut) {
        el.textContent = shortcut;
        el.hidden = false;
      } else {
        el.hidden = true;
      }
    }
  } catch (_) {
    /* ignore */
  }
}

initDelayDropdown();
refreshFolder();
refreshShortcutLabels();
loadDelaySetting();
