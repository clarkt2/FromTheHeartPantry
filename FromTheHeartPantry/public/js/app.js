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
    const aText = a.children[colIndex]?.innerText.trim() || '';
    const bText = b.children[colIndex]?.innerText.trim() || '';
    if (isNumeric) {
      return asc ? (parseFloat(aText) || 0) - (parseFloat(bText) || 0)
                 : (parseFloat(bText) || 0) - (parseFloat(aText) || 0);
    }
    return asc ? aText.localeCompare(bText, undefined, { numeric: true })
               : bText.localeCompare(aText, undefined, { numeric: true });
  });

  rows.forEach(r => tbody.appendChild(r));
}
