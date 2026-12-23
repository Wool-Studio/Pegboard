// Pegboard web API client — talks to a remote mesh node's console server.
// All requests go to the node's base URL; the landing page stores it locally.
const Api = (() => {
  let base = null;

  function setBase(url) { base = String(url || '').replace(/\/+$/, ''); }
  function getBase() { return base; }

  async function request(path, opts = {}) {
    if (!base) throw new Error('no node configured');
    let res;
    try {
      res = await fetch(base + path, {
        ...opts,
        headers: { ...(opts.headers || {}), ...(opts.body ? { 'content-type': 'application/json' } : {}) },
      });
    } catch {
      // Safari reports an unreachable server as a bare "Load failed"; replace
      // it with something actionable.
      throw new Error(
        `Couldn't reach the node at ${base}. Make sure Pegboard is running on that machine ` +
        '(the app starts the console server automatically) and the address is correct. ' +
        'From another device, use the node\'s LAN or mesh address — it does not listen on the internet.'
      );
    }
    if (!res.ok) throw new Error(`node responded ${res.status}`);
    return res.json();
  }

  const get = (path) => request(path);
  const post = (path, body) => request(path, { method: 'POST', body: JSON.stringify(body || {}) });

  return { setBase, getBase, get, post };
})();
