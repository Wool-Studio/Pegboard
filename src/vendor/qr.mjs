/**
 * Loads the vendored qrcode-generator (MIT, Kazuhiko Arase) from
 * src/vendor/qrcode.js into this module's scope without adding a runtime
 * dependency or requiring bundlers. Returns the library's `qrcode` factory.
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cached = { lib: null };

export function loadQr() {
  if (cached.lib) return cached.lib;
  const src = fs.readFileSync(path.join(__dirname, 'qrcode.js'), 'utf8');
  const sandbox = {};
  vm.runInNewContext(src + '\n;globalThis.__qrcode = qrcode;', sandbox, { filename: 'qrcode.js' });
  cached.lib = sandbox.__qrcode;
  if (typeof cached.lib !== 'function') {
    throw new Error('vendored qrcode.js failed to define `qrcode`');
  }
  return cached.lib;
}

/**
 * Renders text as monospace terminal QR art using half-block glyphs so the
 * QR reads roughly square in a terminal. Returns an array of lines.
 */
export function renderQrTerminal(text, { quiet = 2 } = {}) {
  const qrcode = loadQr();
  const qr = qrcode(0, 'M'); // auto type, medium EC
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  // Pad with a quiet zone.
  const size = n + quiet * 2;
  const dark = (r, c) => {
    const rr = r - quiet;
    const cc = c - quiet;
    if (rr < 0 || cc < 0 || rr >= n || cc >= n) return false;
    return qr.isDark(rr, cc);
  };
  const lines = [];
  for (let r = 0; r < size; r += 2) {
    let line = '';
    for (let c = 0; c < size; c++) {
      const top = dark(r, c);
      const bottom = dark(r + 1, c);
      if (top && bottom) line += '█';
      else if (top) line += '▀';
      else if (bottom) line += '▄';
      else line += ' ';
    }
    lines.push(line);
  }
  return lines;
}
