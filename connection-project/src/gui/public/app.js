// Pegboard Mesh Console - frontend logic (no dependencies)

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const CARDS = {
  tinc: '#card-tinc',
  peers: '#card-peers',
  sync: '#card-sync',
  tunnels: '#card-tunnels',
};

function setCard(key, result, headlineOverride) {
  const card = $(CARDS[key]);
  if (!card) return;
  const dot = $('[data-dot]', card);
  const headline = $('[data-headline]', card);
  const output = $('[data-output]', card);

  let cls = 'err';
  let headlineText = '';
  const text = result?.output || '';

  if (result && result.ok) {
    // Inspect agent output for degraded states even when the CLI exits 0.
    if (/NOT running|not running/i.test(text)) {
      cls = 'warn';
      headlineText = 'daemon not running';
    } else if (/"status":\s*"stopped"/.test(text) || /status.*stopped/i.test(text)) {
      cls = 'warn';
      headlineText = 'stopped';
    } else {
      cls = 'ok';
      headlineText = headlineOverride || `healthy · ${result.durationMs ?? '?'}ms`;
    }
  } else if (result && /not found/i.test(text) && !result.error) {
    cls = 'warn';
    headlineText = headlineOverride || 'degraded — dependency missing';
  } else {
    headlineText = result?.error ? `error: ${result.error}` : `failed (exit ${result?.exitCode ?? '?'})`;
  }

  dot.className = `dot ${cls}`;
  headline.textContent = headlineText;

  // For JSON-ish output (possibly preceded by log lines), render a compact
  // key: value summary instead of a raw dump.
  let display = text || result?.error || 'no data';
  const jsonStart = text.indexOf('{');
  if (jsonStart !== -1) {
    try {
      const obj = JSON.parse(text.slice(jsonStart));
      const summary = Object.entries(obj)
        .map(([k, v]) => `${k}: ${typeof v === 'object' && v !== null ? JSON.stringify(v) : v}`)
        .join('\n');
      const prefix = text.slice(0, jsonStart).trim();
      display = [prefix, summary].filter(Boolean).join('\n');
    } catch { /* keep raw */ }
  }
  output.textContent = display;
}

function logAction(text) {
  const list = $('#log');
  if (list.querySelector('.muted')) list.innerHTML = '';
  const li = document.createElement('li');
  const t = new Date().toLocaleTimeString();
  li.innerHTML = `<span class="t">${t}</span>${text}`;
  list.prepend(li);
}

function renderDeps(deps) {
  const list = $('#dep-list');
  const card = $('#card-deps');
  const dot = $('[data-dot]', card);
  const headline = $('[data-headline]', card);
  list.innerHTML = '';
  if (!Array.isArray(deps) || !deps.length) {
    headline.textContent = 'no dependency info';
    dot.className = 'dot warn';
    return;
  }
  const missing = deps.filter((d) => !d.installed);
  dot.className = `dot ${missing.length ? 'warn' : 'ok'}`;
  headline.textContent = missing.length
    ? `${missing.length} missing — auto-install available`
    : 'all dependencies present';
  for (const d of deps) {
    const li = document.createElement('li');
    li.innerHTML = `<span class="p-name">${d.name}</span><span class="p-desc">${d.description || ''}</span>`;
    const tag = document.createElement('span');
    tag.className = d.installed ? 'dot ok' : 'dot err';
    tag.title = d.installed ? `installed: ${d.path}` : 'missing';
    li.appendChild(tag);
    list.appendChild(li);
  }
}

function renderPlugins(plugins) {
  const list = $('#plugin-list');
  list.innerHTML = '';
  if (!Array.isArray(plugins) || !plugins.length) {
    list.innerHTML = '<li class="muted">No plugins found in ./plugins/</li>';
    return;
  }
  for (const p of plugins) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'p-name';
    name.textContent = `${p.displayName}${p.defaultPort ? ` :${p.defaultPort}` : ''}`;
    const desc = document.createElement('span');
    desc.className = 'p-desc';
    desc.textContent = p.description || '';
    const btn = document.createElement('button');
    btn.textContent = p.enabled ? 'Enabled' : 'Enable';
    if (p.enabled) btn.classList.add('on');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      logAction(`plugin ${p.name}: ${p.enabled ? 'disabling' : 'enabling'}…`);
      try {
        const res = await fetch('/api/plugins/toggle', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name: p.name, enable: !p.enabled }),
        });
        const result = await res.json();
        logAction(`plugin ${p.name}: ${result.ok ? (p.enabled ? 'disabled' : 'enabled') : 'failed'}`);
        refresh();
      } catch (e) {
        logAction(`plugin ${p.name}: error — ${e.message}`);
        btn.disabled = false;
      }
    });
    li.append(name, desc, btn);
    list.appendChild(li);
  }
}

async function refresh() {
  const network = $('#network').value.trim() || 'pegboard';
  $('#refresh').disabled = true;
  try {
    const res = await fetch(`/api/status?network=${encodeURIComponent(network)}`);
    const data = await res.json();
    setCard('tinc', data.tinc);
    setCard('peers', data.peers);
    setCard('sync', data.sync);
    setCard('tunnels', data.tunnels);
    renderDeps(data.deps);
    renderPlugins(data.plugins);
    $('#last-updated').textContent = `updated ${new Date().toLocaleTimeString()}`;
  } catch (e) {
    logAction(`refresh failed: ${e.message}`);
  } finally {
    $('#refresh').disabled = false;
  }
}

$('#install-deps').addEventListener('click', async () => {
  const btn = $('#install-deps');
  btn.disabled = true;
  logAction('auto-install: running (may take a few minutes)…');
  try {
    const res = await fetch('/api/deps/install', { method: 'POST' });
    const result = await res.json();
    logAction(`auto-install: ${result.ok ? 'done' : 'failed'} (${result.durationMs}ms)`);
    refresh();
  } catch (e) {
    logAction(`auto-install: error — ${e.message}`);
  } finally {
    btn.disabled = false;
  }
});

async function runAction(endpoint, label) {
  const btn = $$('button[data-action]').find((b) => b.dataset.action === endpoint);
  if (btn) btn.disabled = true;
  logAction(`${label}: running…`);
  try {
    const res = await fetch(endpoint, { method: 'POST' });
    const result = await res.json();
    logAction(`${label}: ${result.ok ? 'ok' : 'failed'} (${result.durationMs}ms)`);
    if (endpoint === '/api/peers') setCard('peers', result);
    return result;
  } catch (e) {
    logAction(`${label}: error — ${e.message}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

$('#refresh').addEventListener('click', refresh);
$$('button[data-action]').forEach((b) =>
  b.addEventListener('click', () => runAction(b.dataset.action, b.textContent.trim()))
);
$('#network').addEventListener('change', refresh);

refresh();
setInterval(refresh, 30000); // auto-refresh every 30s