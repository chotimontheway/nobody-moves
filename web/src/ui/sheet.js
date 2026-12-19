// One small panel over the page, for the wallet, Follow and Share. Escape, the button or a tap beside it closes it.

/**
 * Opens the panel, or changes what is in it.
 * @param {{title: string, html: string}} content `title` is plain text of ours, `html` is already escaped
 * @returns {HTMLDialogElement}
 */
export function openSheet({ title, html }) {
  let sheet = document.querySelector('#sheet');
  if (!sheet) {
    sheet = document.createElement('dialog');
    sheet.id = 'sheet';
    sheet.className = 'sheet';
    sheet.setAttribute('aria-labelledby', 'sheet-title');
    sheet.addEventListener('click', (event) => {
      if (event.target === sheet || event.target.closest('[data-close]')) sheet.close();
    });
    document.body.append(sheet);
  }
  sheet.innerHTML = `<div class="sheet-body"><h2 id="sheet-title">${title}</h2>${html}</div>`;
  if (!sheet.open) sheet.showModal();
  return sheet;
}
