export function renderMcpKeys(endpoint: string) {
  return `<style>
.mcp-keys { display:grid; gap:16px }
.mcp-keys h2,.mcp-keys p { margin:0 }
.mcp-key-form { display:grid; grid-template-columns:minmax(0, 1fr) auto; gap:8px 12px; max-width:540px }
.mcp-key-form label { grid-column:1/-1; font-weight:600 }
.mcp-key-form input,.mcp-key-secret input {
  width:100%; min-width:0; border:1px solid var(--line); border-radius:8px; padding:8px 10px;
  color:var(--text); background:var(--surface)
}
.mcp-key-list { list-style:none; padding:0; margin:0 }
.mcp-key-list li { display:flex; align-items:center; justify-content:space-between; gap:12px; padding:12px 0; border-top:1px solid var(--line) }
.mcp-key-list li div { min-width:0; overflow-wrap:anywhere }
.mcp-key-list small,.mcp-key-list strong { display:block }
.mcp-key-secret { padding:14px; border:1px solid var(--line); border-radius:8px; background:var(--soft) }
.mcp-key-secret label { display:block; margin-top:12px; font-weight:600 }
.mcp-key-secret .key-copy { display:grid; grid-template-columns:minmax(0, 1fr) auto; gap:8px }
.mcp-key-secret input { font:13px ui-monospace,monospace }
.mcp-key-status:empty { display:none }
@media (max-width:480px) {
  .mcp-key-form { grid-template-columns:1fr }
  .mcp-key-form button { justify-self:start }
  .mcp-key-secret .key-copy { grid-template-columns:1fr }
  .mcp-key-secret button { justify-self:start }
}
</style>
<section class="card account-card mcp-keys" aria-labelledby="mcp-keys-title">
  <div><h2 id="mcp-keys-title">MCP API keys</h2><p class="muted">Connect a client on your tailnet to read meetings and transcripts.</p></div>
  <form id="mcp-key-form" class="mcp-key-form" method="post" action="${endpoint}">
    <label for="mcp-key-name">Key name</label>
    <input id="mcp-key-name" name="name" required maxlength="80" placeholder="e.g. Claude Code on laptop" autocomplete="off">
    <button class="primary" type="submit">Create key</button>
  </form>
  <div id="mcp-key-secret" class="mcp-key-secret" hidden>
    <p><strong>Copy your new key now.</strong> It is shown only once.</p>
    <label for="mcp-key-value">API key</label>
    <div class="key-copy"><input id="mcp-key-value" readonly autocomplete="off"><button type="button" data-copy-mcp="mcp-key-value">Copy key</button></div>
    <label for="mcp-key-command">Claude Code command</label>
    <div class="key-copy"><input id="mcp-key-command" readonly autocomplete="off"><button type="button" data-copy-mcp="mcp-key-command">Copy command</button></div>
    <div class="actions"><button id="mcp-key-dismiss" type="button">Done</button></div>
  </div>
  <p id="mcp-key-status" class="mcp-key-status" role="status"></p>
  <p id="mcp-key-empty" class="muted" hidden>No API keys yet.</p>
  <ul id="mcp-key-list" class="mcp-key-list" aria-label="Your API keys" hidden></ul>
</section>
<script>
(() => {
  const form = document.getElementById('mcp-key-form');
  const endpoint = form.action;
  const submit = form.querySelector('button');
  const status = document.getElementById('mcp-key-status');
  const list = document.getElementById('mcp-key-list');
  const empty = document.getElementById('mcp-key-empty');
  const secret = document.getElementById('mcp-key-secret');
  const key = document.getElementById('mcp-key-value');
  const command = document.getElementById('mcp-key-command');
  const when = value => new Date(value).toLocaleString();
  let busy = false;

  async function request(url, body) {
    const options = body === undefined ? {} : { method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Scheduler-Request': '1' }, body: JSON.stringify(body) };
    const response = await fetch(url, options);
    if (response.status === 204) return;
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || 'Request failed. Reload Accounts and try again.');
    return result;
  }
  async function refresh() {
    const keys = await request(endpoint);
    list.replaceChildren(...keys.map(entry => {
      const item = document.createElement('li');
      const info = document.createElement('div');
      const title = document.createElement('strong');
      const dates = document.createElement('small');
      const revoke = document.createElement('button');
      title.textContent = entry.name;
      dates.textContent = entry.prefix + ' · Created ' + when(entry.createdAt) + ' · ' +
        (entry.lastUsedAt ? 'Last used ' + when(entry.lastUsedAt) : 'Never used');
      dates.className = 'muted';
      revoke.type = 'button';
      revoke.textContent = 'Revoke';
      revoke.setAttribute('aria-label', 'Revoke key ' + entry.name);
      revoke.addEventListener('click', async () => {
        if (busy || !window.confirm('Revoke “' + entry.name + '”? Connected clients will lose access.')) return;
        busy = true;
        revoke.disabled = true;
        try {
          await request(endpoint + '/' + encodeURIComponent(entry.prefix) + '/revoke', {});
          if (key.value.startsWith(entry.prefix + '.')) clearSecret();
          await refresh();
          submit.focus();
          status.textContent = 'API key revoked.';
        } catch (error) { status.textContent = error.message; }
        finally { busy = false; revoke.disabled = false; }
      });
      info.append(title, dates);
      item.append(info, revoke);
      return item;
    }));
    list.hidden = !keys.length;
    empty.hidden = !!keys.length;
  }
  function clearSecret() {
    key.value = '';
    command.value = '';
    secret.hidden = true;
    submit.disabled = false;
  }
  document.getElementById('mcp-key-dismiss').addEventListener('click', () => { clearSecret(); submit.focus(); });
  window.addEventListener('pagehide', clearSecret);
  secret.querySelectorAll('[data-copy-mcp]').forEach(button => button.addEventListener('click', async () => {
    const input = document.getElementById(button.dataset.copyMcp);
    try {
      await navigator.clipboard.writeText(input.value);
      status.textContent = button.textContent === 'Copy key' ? 'Key copied.' : 'Command copied.';
    } catch { input.select(); status.textContent = 'Use your device’s copy command to copy the selected text.'; }
  }));
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || !secret.hidden) return;
    busy = true;
    submit.disabled = true;
    try {
      const created = await request(endpoint, { name: new FormData(form).get('name') });
      key.value = created.key;
      command.value = created.command;
      secret.hidden = false;
      secret.querySelector('button').focus();
      form.reset();
      status.textContent = 'API key created.';
      await refresh();
    } catch (error) { status.textContent = error.message; }
    finally { busy = false; submit.disabled = !secret.hidden; }
  });
  refresh().catch(error => { status.textContent = error.message; });
})();
</script>`;
}
