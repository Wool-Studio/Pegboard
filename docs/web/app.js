// Pegboard web console — talks to a remote mesh node (set on the landing page).

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const CARDS = {
  tinc: '#card-tinc',
  peers: '#card-peers',
  peersRaw: '#card-peers-raw',
  sync: '#card-sync',
  tunnels: '#card-tunnels',
};

let nodeOnline = false;

function setNodeState(online, text) {
  nodeOnline = online;
  const dot = $('#node-dot');
  const state = $('#node-state');
  if (dot) dot.classList.toggle('ok', online);
  if (state) state.textContent = text || (online ? 'connected' : 'offline');
}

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
  // Cards without a raw-output element (peers, sync, tunnels) only show the
  // status line; never crash on those.
  if (output) output.textContent = display;
}

function logAction(text) {
  const list = $('#log');
  if (!list) return;
  if (list.querySelector('.muted')) list.innerHTML = '';
  const li = document.createElement('li');
  const t = new Date().toLocaleTimeString();
  li.innerHTML = `<span class="t">${t}</span>${text}`;
  list.prepend(li);
}

// --- Tabs ------------------------------------------------------------------

function switchTab(name) {
  for (const btn of $$('.tab')) {
    const on = btn.dataset.tab === name;
    btn.classList.toggle('on', on);
    btn.setAttribute('aria-selected', String(on));
  }
  for (const panel of $$('.tab-panel')) {
    panel.hidden = panel.dataset.tab !== name;
  }
  try { localStorage.setItem('pegboard-tab', name); } catch {}
}

for (const btn of $$('.tab')) {
  btn.addEventListener('click', () => switchTab(btn.dataset.tab));
}

const hashTab = location.hash.replace('#', '');
const savedTab = ['home', 'services', 'connect', 'logs'].includes(hashTab)
  ? hashTab
  : (localStorage.getItem('pegboard-tab') || 'home');
switchTab(savedTab);

$('#hero-quick-connect').addEventListener('click', () => switchTab('connect'));

// --- Mesh hero summary ------------------------------------------------------

function renderHero(data) {
  const dot = $('#mesh-hero [data-dot]');
  const headline = $('#mesh-headline');
  const sub = $('#mesh-sub');
  const tincText = data.tinc?.output || '';
  const daemonRunning = !/NOT running|not running/i.test(tincText);
  const peerCount = (data.peers?.output || '').match(/Known peers:\s*(\d+)/)?.[1];

  if (daemonRunning) {
    dot.className = 'dot ok';
    headline.textContent = 'Mesh is live';
    sub.textContent = peerCount !== undefined
      ? `${peerCount} peer${peerCount === '1' ? '' : 's'} on "${data.network}" · daemon running`
      : `network "${data.network}" · daemon running`;
  } else {
    dot.className = 'dot warn';
    headline.textContent = 'Mesh is down';
    sub.textContent = `the tinc daemon is not running for "${data.network}" — start it below or from the Logs tab`;
  }
}

// Start the mesh daemon. On macOS the node asks for admin access once
// (native prompt) because tincd needs root for the tunnel interface.
async function startMesh(network, btn = null) {
  if (btn) btn.disabled = true;
  logAction('mesh: starting daemon (approve the admin prompt on the node if it appears)…');
  try {
    const result = await Api.post('/api/mesh/start', { network });
    const daemon = result.daemon || {};
    if (result.ok && daemon.status === 'running') {
      logAction(`mesh: daemon running${daemon.already ? ' (was already up)' : ''}`);
    } else {
      const detail = daemon.error || (result.output || result.error || 'unknown error').split('\n')[0];
      logAction(`mesh: start failed — ${detail}`);
    }
    await refresh();
    return Boolean(result.ok && daemon.status === 'running');
  } catch (e) {
    logAction(`mesh: error — ${e.message}`);
    return false;
  } finally {
    if (btn) btn.disabled = false;
  }
}

$('#hero-start-daemon').addEventListener('click', () => {
  startMesh($('#network').value.trim() || 'pegboard', $('#hero-start-daemon'));
});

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

async function postJson(endpoint, payload) {
  return Api.post(endpoint, payload);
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
    const data = await Api.get(`/api/status?network=${encodeURIComponent(network)}`);
    setCard('tinc', data.tinc);
    setCard('peers', data.peers);
    setCard('peersRaw', data.peers);
    setCard('sync', data.sync);
    setCard('tunnels', data.tunnels);
    renderDeps(data.deps);
    renderPlugins(data.plugins);
    renderVncQuality(data.vncQuality);
    renderHero(data);
    setNodeState(true, 'connected');
    $('#last-updated').textContent = `updated ${new Date().toLocaleTimeString()}`;
  } catch (e) {
    setNodeState(false, 'offline — retrying…');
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
    const result = await postJson('/api/deps/install', {});
    const deps = Array.isArray(result.deps) ? result.deps : [];
    const brewMissing = deps.find((d) => d.status === 'brew-missing');
    if (brewMissing) {
      logAction(`auto-install: Homebrew is missing on the node — ${brewMissing.hint || 'install Homebrew first, then retry'}`);
    } else {
      logAction(`auto-install: ${result.ok ? 'done' : 'failed'} (${result.durationMs}ms)`);
    }
    await refresh();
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
    const result = await Api.post(endpoint, {});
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

// --- Updater ----------------------------------------------------------------

async function checkForUpdates({ silent = false } = {}) {
  const btn = $('#check-updates');
  if (btn) btn.disabled = true;
  if (!silent) logAction('update: checking…');
  try {
    const data = await Api.get('/api/update/check');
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
    const result = await Api.post('/api/update/run', {});
    logAction(`update: ${result.ok ? 'installer opened' : 'failed — ' + (result.output || result.error || '').split('\n')[0]}`);
  } catch (e) {
    logAction(`update: error — ${e.message}`);
  }
}

$('#check-updates').addEventListener('click', () => checkForUpdates());

// --- Connect: invite + join flow -------------------------------------------

function renderQrInto(el, text) {
  el.innerHTML = '';
  try {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    el.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    const svg = el.querySelector('svg');
    if (svg) { svg.removeAttribute('width'); svg.removeAttribute('height'); }
  } catch (e) {
    el.textContent = 'QR failed to render';
  }
}

$('#invite-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const btn = $('#invite-create');
  const errEl = $('#invite-error');
  btn.disabled = true;
  errEl.hidden = true;
  logAction('invite: generating…');
  try {
    const network = $('#invite-network').value.trim() || $('#network').value.trim() || 'pegboard';
    const payload = { network };
    const hostName = $('#invite-hostname').value.trim();
    if (hostName) payload.hostName = hostName;
    if ($('#invite-no-expiry').checked) payload.expiresDays = 0;
    const result = await postJson('/api/join/create', payload);
    if (!result.ok) {
      errEl.textContent = result.error || 'invite creation failed';
      errEl.hidden = false;
      logAction(`invite: failed — ${result.error || 'see logs'}`);
      return;
    }
    logAction(`invite: created for "${result.network}"`);
    $('#invite-result').hidden = false;
    renderQrInto($('#invite-qr'), result.url);
    $('#invite-code').textContent = result.code;
    $('#invite-expiry').textContent = result.invite?.expiresAt
      ? `Expires ${new Date(result.invite.expiresAt).toLocaleString()}`
      : 'Never expires';
    // The host needs its daemon up for the invite to actually connect.
    $('#network').value = result.network;
    await startMesh(result.network);
  } catch (e) {
    errEl.textContent = `error — ${e.message}`;
    errEl.hidden = false;
    logAction(`invite: error — ${e.message}`);
  } finally {
    btn.disabled = false;
  }
});

$('#invite-copy').addEventListener('click', async () => {
  const code = $('#invite-code').textContent;
  if (!code) return;
  try {
    await navigator.clipboard.writeText(`pegboard://join?i=${code}`);
    $('#invite-copy').textContent = '✓ Copied';
    setTimeout(() => { $('#invite-copy').textContent = 'Copy'; }, 1500);
  } catch {
    const range = document.createRange();
    range.selectNodeContents($('#invite-code'));
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
  }
});

$('#join-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  const btn = $('#join-submit');
  const errEl = $('#join-error');
  const outEl = $('#join-output');
  const invite = $('#join-code').value.trim();
  if (!invite) {
    errEl.textContent = 'paste a pairing code or pegboard:// link first';
    errEl.hidden = false;
    return;
  }
  btn.disabled = true;
  errEl.hidden = true;
  outEl.hidden = true;
  logAction('join: connecting…');
  try {
    const payload = { invite };
    const name = $('#join-name').value.trim();
    if (name) payload.name = name;
    payload.json = true;
    const result = await postJson('/api/join/join', payload);
    outEl.textContent = (result.output || result.error || '').trim();
    outEl.hidden = false;
    logAction(`join: ${result.ok ? 'joined' : 'failed — ' + (result.output || result.error || '').split('\n')[0]}`);
    if (result.ok) {
      // Remember the device name for this node so re-joining keeps the same
      // mesh identity instead of registering a duplicate device.
      const activeUrl = (Store.getActive() || {}).url || '';
      if (activeUrl && name) Store.setJoinName(activeUrl, name);
      ev.target.reset();
      const joined = result.result || {};
      if (joined.network) $('#network').value = joined.network;
      await refresh();
      // One click should be enough: bring the mesh up right after joining.
      await startMesh(joined.network || $('#network').value.trim() || 'pegboard');
    }
  } catch (e) {
    errEl.textContent = `error — ${e.message}`;
    errEl.hidden = false;
    logAction(`join: error — ${e.message}`);
  } finally {
    btn.disabled = false;
  }
});

// --- Node banner -------------------------------------------------------------

$('#change-node').addEventListener('click', () => {
  Store.clearActive();
  location.href = './index.html';
});

$('#reconnect').addEventListener('click', () => refresh());

// If the network field still holds the placeholder default, detect the
// network(s) this node actually joined so we check the right daemon.
async function detectNetwork() {
  try {
    const data = await Api.get('/api/networks');
    const nets = Array.isArray(data.networks) ? data.networks : [];
    const input = $('#network');
    const current = (input.value || '').trim();
    if (nets.length && (!current || current === 'pegboard') && !nets.includes(current)) {
      input.value = nets[0];
    }
  } catch { /* node without /api/networks — keep the default */ }
}

// --- Boot --------------------------------------------------------------------

const active = Store.getActive();
if (!active || !active.url) {
  location.replace('./index.html');
} else {
  Api.setBase(active.url);
  $('#node-url').textContent = active.url;
  if (active.label) $('#version-chip').textContent = active.label;
  // Pre-fill the join name remembered for this node (keeps a stable identity).
  const rememberedName = Store.getJoinName(active.url);
  if (rememberedName) $('#join-name').value = rememberedName;
  (async () => {
    await detectNetwork();
    refresh();
  })();
  // Auto-reconnect: keep polling even while "offline" so the banner flips
  // back to connected the moment the node comes back.
  setInterval(refresh, 15000);
  setTimeout(() => checkForUpdates({ silent: true }), 3000);
}
