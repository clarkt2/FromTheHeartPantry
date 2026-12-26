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
