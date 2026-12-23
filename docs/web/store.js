// Pegboard web store — localStorage-backed node registry (zero dependencies).
const Store = (() => {
  const KEY_NODES = '***';
  const KEY_ACTIVE = 'peg…e.v1';
  const KEY_JOIN_NAMES = 'peg…s.v1';

  function read(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch { return fallback; }
  }

  function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch {}
  }

  return {
    getNodes() { return read(KEY_NODES, []); },
    addNode(node) {
      const nodes = this.getNodes().filter((n) => n.url !== node.url);
      nodes.push(node);
      write(KEY_NODES, nodes);
    },
    removeNode(url) {
      write(KEY_NODES, this.getNodes().filter((n) => n.url !== url));
    },
    getActive() { return read(KEY_ACTIVE, null); },
    setActive(active) { write(KEY_ACTIVE, active); },
    clearActive() { try { localStorage.removeItem(KEY_ACTIVE); } catch {} },
    // Remember the device name used per node, so re-joining keeps the same
    // mesh identity instead of registering a "new" device every time.
    getJoinNames() { return read(KEY_JOIN_NAMES, {}); },
    getJoinName(url) { return this.getJoinNames()[url] || ''; },
    setJoinName(url, name) {
      const names = this.getJoinNames();
      names[url] = name;
      write(KEY_JOIN_NAMES, names);
    },
  };
})();
