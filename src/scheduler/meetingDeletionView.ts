export function deleteMeetingUI(basePath: string): string {
  return `<style>
#meeting-delete-dialog { width:min(440px, calc(100% - 32px)); max-height:calc(100dvh - 32px); border:1px solid var(--line); border-radius:14px; padding:24px; color:var(--text); background:var(--surface); }
#meeting-delete-dialog::backdrop { background:rgba(15,23,42,.62); }
#meeting-delete-dialog h2 { margin:0; overflow-wrap:anywhere; }
#meeting-delete-dialog .actions { justify-content:flex-end; margin:20px 0 0; }
#meeting-delete-dialog p { overflow-wrap:anywhere; }
#meeting-delete-confirm { background:#a52c35; border-color:#a52c35; color:white; }
[data-delete-meeting] { color:inherit; }
.history-meeting-actions { margin:12px 0; align-items:center; }
.history-meeting-actions p { margin:0; }
#meeting-delete-status:empty { display:none; }
</style>
<dialog id="meeting-delete-dialog" aria-labelledby="meeting-delete-title" aria-describedby="meeting-delete-message">
  <h2 id="meeting-delete-title">Delete meeting?</h2>
  <p id="meeting-delete-message"></p>
  <p id="meeting-delete-status" role="status"></p>
  <div class="actions">
    <button type="button" id="meeting-delete-cancel" autofocus>Cancel</button>
    <button type="button" id="meeting-delete-confirm">Delete permanently</button>
  </div>
</dialog><script>
(() => {
  const dialog = document.getElementById('meeting-delete-dialog');
  const title = document.getElementById('meeting-delete-title');
  const message = document.getElementById('meeting-delete-message');
  const status = document.getElementById('meeting-delete-status');
  const cancel = document.getElementById('meeting-delete-cancel');
  const confirm = document.getElementById('meeting-delete-confirm');
  let bot;
  let pending = false;
  document.addEventListener('click', event => {
    const button = event.target.closest('[data-delete-meeting]');
    if (!button) return;
    bot = button.dataset.deleteMeeting;
    const row = Array.from(document.querySelectorAll('.history-entry')).find(item => item.dataset.historyId === bot);
    const name = row?.querySelector('h2')?.textContent || document.getElementById('transcript-title').textContent;
    const reason = row?.querySelector('[data-delete-reason]')?.textContent;
    title.textContent = 'Delete ' + name + '?';
    message.textContent = 'The recording, transcripts, and meeting data will be permanently deleted.';
    status.textContent = reason || '';
    confirm.disabled = !!reason;
    dialog.showModal();
    cancel.focus();
  });
  cancel.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => { if (pending) event.preventDefault(); });
  confirm.addEventListener('click', async () => {
    if (pending) return;
    pending = true;
    cancel.disabled = confirm.disabled = true;
    status.textContent = 'Deleting meeting…';
    try {
      const response = await fetch(${JSON.stringify(basePath)} + '/history/' + encodeURIComponent(bot) + '/delete', {
        method: 'POST', headers: { 'X-Scheduler-Request': '1' }
      });
      if (response.ok) { location.reload(); return; }
      const result = await response.json().catch(() => ({}));
      status.textContent = result.error || 'Deletion could not be confirmed. Check History before retrying.';
    } catch {
      status.textContent = 'Deletion could not be confirmed. Check History before retrying.';
    }
    pending = cancel.disabled = confirm.disabled = false;
    cancel.focus();
  });
})();
</script>`;
}
