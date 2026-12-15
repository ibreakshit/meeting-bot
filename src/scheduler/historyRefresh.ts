export const historyRefreshScript = `
(() => {
  const list = document.querySelector('.history-list');
  const pagination = document.querySelector('.history-pagination');
  const readRows = parent => new Map(Array.from(parent.children, row => [row.dataset.historyId, row]));
  const snapshots = new Map();

  async function refreshHistory() {
    try {
      if (document.hidden) return;
      const response = await fetch(list.dataset.refreshUrl);
      if (!response.ok || response.redirected) return;
      const template = document.createElement('template');
      template.innerHTML = await response.text();
      const nextList = template.content.querySelector('.history-list');
      const nextPagination = template.content.querySelector('.history-pagination');
      if (!nextList || !nextPagination) return;
      if (pagination.innerHTML !== nextPagination.innerHTML) pagination.replaceChildren(...nextPagination.children);
      list.dataset.refreshUrl = nextList.dataset.refreshUrl;
      localizeTimes(nextList);
      const current = readRows(list);
      let position = list.firstElementChild;
      for (const [id, next] of readRows(nextList)) {
        const row = current.get(id) || next;
        const snapshot = next.innerHTML;
        if (row !== next && snapshots.get(id) !== snapshot) {
          const panels = row.querySelectorAll('[data-history-panel]');
          const open = new Set(Array.from(panels).filter(panel => panel.open).map(panel => panel.dataset.historyPanel));
          const active = document.activeElement;
          const focusedPanel = row.contains(active) && active.closest('[data-history-panel]')?.dataset.historyPanel;
          const viewButton = row.querySelector('[data-meeting-bot]');
          const nextButton = next.querySelector('[data-meeting-bot]');
          if (viewButton && nextButton) nextButton.replaceWith(viewButton);
          const status = row.querySelector('.detail');
          const nextStatus = next.querySelector('.detail');
          // Keep the live region attached while updating its text and the rest of the row.
          if (status && nextStatus) {
            if (status.innerHTML !== nextStatus.innerHTML) status.replaceChildren(...nextStatus.childNodes);
            for (const element of Array.from(row.childNodes)) {
              if (element !== status) element.remove();
            }
            while (next.firstChild !== nextStatus) row.insertBefore(next.firstChild, status);
            while (nextStatus.nextSibling) row.append(nextStatus.nextSibling);
          } else row.replaceChildren(...next.childNodes);
          for (const panel of row.querySelectorAll('[data-history-panel]')) {
            panel.open = open.has(panel.dataset.historyPanel);
            if (panel.dataset.historyPanel === focusedPanel) panel.querySelector('summary').focus({ preventScroll: true });
          }
          if (active === viewButton) viewButton.focus({ preventScroll: true });
        }
        if (row !== position) list.insertBefore(row, position);
        position = row.nextElementSibling;
        snapshots.set(id, snapshot);
        current.delete(id);
      }
      for (const [id, row] of current) {
        row.remove();
        snapshots.delete(id);
      }
    } catch {
      // Keep the last visible snapshot and retry after a transient failure.
    } finally {
      setTimeout(refreshHistory, 5000);
    }
  }
  setTimeout(refreshHistory, 5000);
})();
`;
