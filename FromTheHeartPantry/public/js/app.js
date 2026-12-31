function getCellSortValue(cell) {
  if (!cell) return '';
  const select = cell.querySelector('select');
  if (select) {
    return select.options[select.selectedIndex]?.text.trim() || '';
  }
  const input = cell.querySelector('input');
  if (input) {
    if (input.type === 'checkbox') return input.checked ? '1' : '0';
    return input.value.trim();
  }
  return cell.innerText.trim();
}

function sortTable(tableId, colIndex, isNumeric = false) {
  const table = document.getElementById(tableId);
  const tbody = table.querySelector('tbody');
  const headers = table.querySelectorAll('th');
  const currentHeader = headers[colIndex];
  const asc = !currentHeader.classList.contains('sort-asc');

  headers.forEach(h => h.classList.remove('sort-asc', 'sort-desc'));
  currentHeader.classList.add(asc ? 'sort-asc' : 'sort-desc');

  const rows = Array.from(tbody.querySelectorAll('tr'));
  rows.sort((a, b) => {
    const aText = getCellSortValue(a.children[colIndex]);
    const bText = getCellSortValue(b.children[colIndex]);
    if (isNumeric) {
      return asc ? (parseFloat(aText) || 0) - (parseFloat(bText) || 0)
                 : (parseFloat(bText) || 0) - (parseFloat(aText) || 0);
    }
    return asc ? aText.localeCompare(bText, undefined, { numeric: true })
               : bText.localeCompare(aText, undefined, { numeric: true });
  });

  rows.forEach(r => tbody.appendChild(r));
}

function formatPhoneNumber(value) {
  if (value === null || value === undefined || value === '') return '';
  let digits = String(value).replace(/\D/g, '');
  if (digits.length === 11 && digits.startsWith('1')) {
    digits = digits.slice(1);
  }
  digits = digits.slice(0, 10);
  if (digits.length === 0) return '';
  if (digits.length <= 3) return `(${digits}`;
  if (digits.length <= 6) return `(${digits.slice(0, 3)}) ${digits.slice(3)}`;
  return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
}

function applyPhoneMask(input) {
  input.value = formatPhoneNumber(input.value);
}

// --- Dirty-record edit guard (blocks leaving an unsaved record until Save or Discard) ---

function getFieldValue(el) {
  if (el.type === 'checkbox') return el.checked ? '1' : '0';
  return String(el.value ?? '').trim();
}

function captureScopeOriginals(root = document) {
  const scopes = root.querySelectorAll('[data-dirty-scope]');
  scopes.forEach(scope => {
    scope.querySelectorAll('input, select, textarea').forEach(el => {
      el.dataset.original = getFieldValue(el);
    });
    updateScopeDirtyUI(scope);
  });
}

function isScopeDirty(scope) {
  if (!scope) return false;
  const fields = scope.querySelectorAll('input, select, textarea');
  for (const el of fields) {
    if (el.dataset.original === undefined) continue;
    if (getFieldValue(el) !== el.dataset.original) return true;
  }
  return false;
}

function updateScopeDirtyUI(scope) {
  if (!scope) return;
  const dirty = isScopeDirty(scope);
  scope.dataset.dirty = dirty ? 'true' : 'false';
  scope.style.background = dirty ? '#fef3c7' : '';
  const discardBtn = scope.querySelector('.btn-discard-scope');
  if (discardBtn) {
    discardBtn.style.display = dirty ? 'inline-flex' : 'none';
  }
}

function discardScope(scope) {
  if (!scope) return;
  scope.querySelectorAll('input, select, textarea').forEach(el => {
    if (el.dataset.original === undefined) return;
    if (el.type === 'checkbox') {
      el.checked = el.dataset.original === '1';
    } else {
      el.value = el.dataset.original;
    }
  });
  updateScopeDirtyUI(scope);
}

function findDirtyScope(root = document) {
  return root.querySelector('[data-dirty-scope][data-dirty="true"]');
}

function installDirtyGuard(options = {}) {
  const onBlocked = options.onBlocked || (() => {});
  const onStateChange = options.onStateChange || (() => {});
  let lastWarningAt = 0;

  function notifyBlocked(dirtyScope) {
    const now = Date.now();
    if (now - lastWarningAt > 300) {
      lastWarningAt = now;
      onBlocked(dirtyScope);
    }
  }

  document.addEventListener('input', (e) => {
    const scope = e.target.closest?.('[data-dirty-scope]');
    if (scope) {
      updateScopeDirtyUI(scope);
      onStateChange(findDirtyScope());
    }
  }, true);

  document.addEventListener('change', (e) => {
    const scope = e.target.closest?.('[data-dirty-scope]');
    if (scope) {
      updateScopeDirtyUI(scope);
      onStateChange(findDirtyScope());
    }
  }, true);

  document.addEventListener('focusin', (e) => {
    const dirtyScope = findDirtyScope();
    if (!dirtyScope) return;
    if (dirtyScope.contains(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    notifyBlocked(dirtyScope);
    const firstField = dirtyScope.querySelector('input:not([type="hidden"]), select, textarea');
    if (firstField) {
      setTimeout(() => firstField.focus(), 0);
    }
  }, true);

  document.addEventListener('mousedown', (e) => {
    const dirtyScope = findDirtyScope();
    if (!dirtyScope) return;
    if (dirtyScope.contains(e.target)) return;
    const interactive = e.target.closest?.('a, button, input, select, textarea, tr.tappable-row, th[onclick]');
    if (!interactive) return;
    e.preventDefault();
    e.stopPropagation();
    notifyBlocked(dirtyScope);
    const firstField = dirtyScope.querySelector('input:not([type="hidden"]), select, textarea');
    if (firstField) firstField.focus();
  }, true);

  document.addEventListener('click', (e) => {
    const dirtyScope = findDirtyScope();
    if (!dirtyScope) return;
    if (dirtyScope.contains(e.target)) return;
    const interactive = e.target.closest?.('a, button, input, select, textarea, tr.tappable-row, th[onclick]');
    if (!interactive) return;
    e.preventDefault();
    e.stopPropagation();
    notifyBlocked(dirtyScope);
  }, true);

  document.addEventListener('keydown', (e) => {
    const dirtyScope = findDirtyScope();
    if (!dirtyScope) return;
    if (e.key === 'Escape' && dirtyScope.contains(e.target)) {
      e.preventDefault();
      discardScope(dirtyScope);
      onStateChange(findDirtyScope());
      return;
    }
    if (e.key === 'Tab' && dirtyScope.contains(e.target)) {
      const focusables = Array.from(dirtyScope.querySelectorAll('input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])'))
        .filter(el => el.offsetParent !== null);
      if (focusables.length === 0) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && e.target === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && e.target === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }, true);
}
