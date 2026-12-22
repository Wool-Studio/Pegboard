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

async function postJson(endpoint, payload) {
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return res.json();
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
    li.classList.add('plugin-row');

    const top = document.createElement('div');
    top.className = 'p-top';
    const name = document.createElement('span');
    name.className = 'p-name';
    name.textContent = `${p.displayName}${p.defaultPort ? ` :${p.defaultPort}` : ''}`;
    if (p.custom) {
      const tag = document.createElement('span');
      tag.className = 'p-tag';
      tag.textContent = 'custom';
      name.appendChild(tag);
    }
    const desc = document.createElement('span');
    desc.className = 'p-desc';
    desc.textContent = p.description || '';
    top.append(name, desc);

    const actions = document.createElement('div');
    actions.className = 'p-actions';

    const toggleBtn = document.createElement('button');
    toggleBtn.textContent = p.enabled ? 'Enabled' : 'Enable';
    if (p.enabled) toggleBtn.classList.add('on');
    toggleBtn.addEventListener('click', async () => {
      toggleBtn.disabled = true;
      logAction(`plugin ${p.name}: ${p.enabled ? 'disabling' : 'enabling'}…`);
      try {
        const result = await postJson('/api/plugins/toggle', { name: p.name, enable: !p.enabled });
        logAction(`plugin ${p.name}: ${result.ok ? (p.enabled ? 'disabled' : 'enabled') : 'failed'}`);
        refresh();
      } catch (e) {
        logAction(`plugin ${p.name}: error — ${e.message}`);
        toggleBtn.disabled = false;
      }
    });
    actions.appendChild(toggleBtn);

    // Forward button: make the service reachable on a local port through the mesh.
    const fwdBtn = document.createElement('button');
    fwdBtn.textContent = 'Forward';
    fwdBtn.addEventListener('click', async () => {
      fwdBtn.disabled = true;
      const host = prompt(`Forward ${p.displayName} — target host on the mesh (peer tinc IP, blank = ${p.defaultTargetHost || 'local'}):`, p.defaultTargetHost || '');
      if (host === null) { fwdBtn.disabled = false; return; }
      logAction(`plugin ${p.name}: starting forward…`);
      try {
        const result = await postJson('/api/plugins/forward', { name: p.name, host });
        logAction(`plugin ${p.name}: ${result.ok ? 'forwarding' : 'failed — ' + (result.output || '').split('\n')[0]}`);
        refresh();
      } catch (e) {
        logAction(`plugin ${p.name}: error — ${e.message}`);
      } finally {
        fwdBtn.disabled = false;
      }
    });
    actions.appendChild(fwdBtn);

    if (p.custom) {
      const rmBtn = document.createElement('button');
      rmBtn.textContent = 'Remove';
      rmBtn.classList.add('danger');
      rmBtn.addEventListener('click', async () => {
        if (!confirm(`Remove custom plugin ${p.name}?`)) return;
        logAction(`plugin ${p.name}: removing…`);
        try {
          const result = await postJson('/api/plugins/remove', { name: p.name });
          logAction(`plugin ${p.name}: ${result.ok ? 'removed' : 'failed'}`);
          refresh();
        } catch (e) {
          logAction(`plugin ${p.name}: error — ${e.message}`);
        }
      });
      actions.appendChild(rmBtn);
    }

    li.append(top, actions);
    list.appendChild(li);
  }
}

$('#add-plugin-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const payload = {
    name: $('#plugin-name').value.trim(),
    port: Number($('#plugin-port').value),
  };
  const display = $('#plugin-display').value.trim();
  const host = $('#plugin-host').value.trim();
  if (display) payload.display = display;
  if (host) payload.host = host;
  logAction(`plugins: adding "${payload.name}" (tcp/${payload.port})…`);
  try {
    const result = await postJson('/api/plugins/add', payload);
    logAction(`plugins: ${result.ok ? 'added' : 'failed — ' + (result.output || '').split('\n')[0]}`);
    if (result.ok) {
      ev.target.reset();
      $('#add-plugin-form-wrap').open = false;
      refresh();
    }
  } catch (e) {
    logAction(`plugins: error — ${e.message}`);
  }
});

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
    renderVncQuality(data.vncQuality);
    $('#last-updated').textContent = `updated ${new Date().toLocaleTimeString()}`;
  } catch (e) {
    logAction(`refresh failed: ${e.message}`);
  } finally {
    $('#refresh').disabled = false;
  }
}

const VNC_QUALITY_PROFILES = {
  low: { label: 'Low (~30 fps)', description: 'Heavy compression, best for slow links or battery saving.' },
  medium: { label: 'Medium (~60 fps)', description: 'Balanced compression and framerate for everyday use.' },
  max: { label: 'Max (device maximum)', description: 'No throttling or compression caps — as much as the device allows.' },
};

function renderVncQuality(q) {
  const card = $('#card-vnc-quality');
  if (!card) return;
  const headline = $('[data-headline]', card);
  const desc = $('#vnc-quality-desc');
  const buttons = $$('#vnc-quality-options button');
  const profile = q?.profile || 'medium';
  const meta = VNC_QUALITY_PROFILES[profile] || VNC_QUALITY_PROFILES.medium;
  headline.textContent = `${meta.label} · ${q?.fps ?? '—'} fps target`;
  desc.textContent = meta.description;
  for (const btn of buttons) {
    btn.classList.toggle('on', btn.dataset.profile === profile);
    btn.setAttribute('aria-checked', String(btn.dataset.profile === profile));
  }
}

for (const btn of $$('#vnc-quality-options button')) {
  btn.addEventListener('click', async () => {
    const profile = btn.dataset.profile;
    btn.disabled = true;
    logAction(`vnc quality: setting "${profile}"…`);
    try {
      const result = await postJson('/api/vnc-quality/set', { profile });
      logAction(`vnc quality: ${result.ok ? `set to ${profile}` : 'failed'}`);
      refresh();
    } catch (e) {
      logAction(`vnc quality: error — ${e.message}`);
    } finally {
      btn.disabled = false;
    }
  });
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

// --- Updater (issue: keep desktop from going out of date) -------------------

async function checkForUpdates({ silent = false } = {}) {
  const btn = $('#check-updates');
  if (btn) btn.disabled = true;
  if (!silent) logAction('update: checking…');
  try {
    const res = await fetch('/api/update/check');
    const data = await res.json();
    const info = data.info;
    if (!info) {
      if (!silent) logAction('update: check failed');
      return;
    }
    if (info.error) {
      if (!silent) logAction(`update: ${info.error}`);
      return;
    }
    if (info.updateAvailable) {
      logAction(`update available: ${info.current} → ${info.latest}`);
      if (confirm(`Pegboard update available: ${info.current} → ${info.latest}\n\nDownload and install now?`)) {
        runUpdate();
      }
    } else if (!silent) {
      logAction(`update: up to date (v${info.current})`);
    }
  } catch (e) {
    if (!silent) logAction(`update: error — ${e.message}`);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function runUpdate() {
  logAction('update: downloading…');
  try {
    const res = await fetch('/api/update/run', { method: 'POST' });
    const result = await res.json();
    logAction(`update: ${result.ok ? 'installer opened' : 'failed — ' + (result.output || result.error || '').split('\n')[0]}`);
  } catch (e) {
    logAction(`update: error — ${e.message}`);
  }
}

$('#check-updates').addEventListener('click', () => checkForUpdates());
// Quiet background check on load so stale installs notice without clicking.
setTimeout(() => checkForUpdates({ silent: true }), 2000);

refresh();
setInterval(refresh, 30000); // auto-refresh every 30s