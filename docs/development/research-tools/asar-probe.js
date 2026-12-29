// Read-only ASAR inspector for installed DSH resources.
// Usage:
//   node asar-probe.js list <prefix> [depth]
//   node asar-probe.js cat <internal/path>
//   node asar-probe.js grep <regex> <prefix> [maxMatches]
const fs = require('fs');
const path = require('path');

const ASAR = 'D:/Program Files/DeepSeek Harness/resources/app.asar';
const UNPACKED = 'D:/Program Files/DeepSeek Harness/resources/app.asar.unpacked';

const fd = fs.openSync(ASAR, 'r');
const sizeBuf = Buffer.alloc(8);
fs.readSync(fd, sizeBuf, 0, 8, 0);
const headerSize = sizeBuf.readUInt32LE(4);
const headerBuf = Buffer.alloc(headerSize);
fs.readSync(fd, headerBuf, 0, headerSize, 8);
const jsonLen = headerBuf.readUInt32LE(4);
const header = JSON.parse(headerBuf.toString('utf8', 8, 8 + jsonLen));
const dataOffset = 8 + headerSize;

function walk(node, prefix, out) {
  for (const [name, child] of Object.entries(node.files || {})) {
    const p = prefix ? prefix + '/' + name : name;
    out.push({ path: p, node: child });
    if (child.files) walk(child, p, out);
  }
}

function readEntry(entry) {
  if (entry.unpacked) {
    return fs.readFileSync(path.join(UNPACKED, entry._path));
  }
  const buf = Buffer.alloc(entry.size);
  fs.readSync(fd, buf, 0, entry.size, dataOffset + Number(entry.offset));
  return buf;
}

function annotate(entries) {
  for (const e of entries) e.node._path = e.path;
}

const cmd = process.argv[2];
if (cmd === 'list') {
  const prefix = (process.argv[3] || '').replace(/^\/+|\/+$/g, '');
  const depth = Number(process.argv[4] || 1);
  let node = header;
  if (prefix) {
    for (const part of prefix.split('/')) {
      node = node.files && node.files[part];
      if (!node) { console.error('not found: ' + prefix); process.exit(2); }
    }
  }
  const entries = [];
  walk(node, prefix, entries);
  let count = 0;
  for (const e of entries) {
    const rel = prefix ? e.path.slice(prefix.length + 1) : e.path;
    if (rel.split('/').length <= depth) {
      console.log((e.node.files ? 'D ' : 'F ') + e.path + (e.node.files ? '' : ' ' + e.node.size + (e.node.unpacked ? ' unpacked' : '')));
      count++;
    }
  }
  console.error('entries listed: ' + count);
} else if (cmd === 'cat') {
  const p = process.argv[3].replace(/^\/+|\/+$/g, '');
  let node = header;
  for (const part of p.split('/')) {
    node = node.files && node.files[part];
    if (!node) { console.error('not found: ' + p); process.exit(2); }
  }
  if (node.files) { console.error('is directory: ' + p); process.exit(2); }
  node._path = p;
  process.stdout.write(readEntry(node));
} else if (cmd === 'extract') {
  const prefix = process.argv[3].replace(/^\/+|\/+$/g, '');
  const dest = process.argv[4];
  const re = process.argv[5] ? new RegExp(process.argv[5], 'i') : null;
  let node = header;
  for (const part of prefix.split('/')) node = node.files && node.files[part];
  if (!node) { console.error('not found: ' + prefix); process.exit(2); }
  const entries = [];
  walk(node, prefix, entries);
  annotate(entries);
  let n = 0;
  for (const e of entries) {
    if (e.node.files) continue;
    const rel = e.path.slice(prefix.length + 1);
    if (re && !re.test(rel)) continue;
    const out = path.join(dest, rel);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    fs.writeFileSync(out, readEntry(e.node));
    n++;
  }
  console.error('extracted ' + n + ' files to ' + dest);
} else if (cmd === 'grep') {
  const re = new RegExp(process.argv[3], 'i');
  const prefix = (process.argv[4] || '').replace(/^\/+|\/+$/g, '');
  const max = Number(process.argv[5] || 200);
  let node = header;
  for (const part of prefix.split('/')) node = node.files && node.files[part];
  if (!node) { console.error('not found: ' + prefix); process.exit(2); }
  const entries = [];
  walk(node, prefix, entries);
  annotate(entries);
  let hits = 0;
  for (const e of entries) {
    if (e.node.files) continue;
    if (!/\.(js|mjs|cjs|d\.ts|json|yml|yaml|md|txt)$/i.test(e.path)) continue;
    let text;
    try { text = readEntry(e.node).toString('utf8'); } catch { continue; }
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) {
        console.log(e.path + ':' + (i + 1) + ':' + lines[i].slice(0, 500));
        if (++hits >= max) { console.error('hit limit ' + max); process.exit(0); }
      }
    }
  }
  console.error('hits: ' + hits);
} else {
  console.error('unknown cmd');
  process.exit(1);
}
