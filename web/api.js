// Pegboard web API client — talks to a remote mesh node's console server.
// All requests go to the node's base URL; the landing page stores it locally.
const Api = (() => {
  let base = null;

  function setBase(url) { base = String(url || '').replace(/\/+$/, ''); }
  function getBase() { return base; }

  async function request(path, opts = {}) {
    if (!base) throw new Error('no node configured');
    const res = await fetch(base + path, {
      ...opts,
      headers: { ...(opts.headers || {}), ...(opts.body ? { 'content-type': 'application/json' } : {}) },
    });
    if (!res.ok) throw new Error(`node responded ${res.status}`);
    return res.json();
  }

  const get = (path) => request(path);
  const post = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body || {}) });

  return { setBase, getBase, get, post };
})();
