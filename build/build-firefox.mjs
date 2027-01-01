// Builds the Firefox MV3 extension package (.xpi) and optional unpacked directory
// from the compiled dist/ bundles. Works standalone from an AMO source submission ZIP.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
let outDir = path.join(root, 'build-out');
let unpackedDir = '';
let skipBuild = false;
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--out' && args[i + 1]) outDir = path.resolve(root, args[++i]);
  else if (args[i] === '--dir' && args[i + 1]) unpackedDir = path.resolve(root, args[++i]);
  else if (args[i] === '--skip-build') skipBuild = true;
}

if (!skipBuild) {
  execFileSync(process.execPath, [path.join(root, 'build', 'build.mjs')], { cwd: root, stdio: 'inherit' });
}

const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const version = manifest.version;
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Invalid manifest version: ${version}`);

const EXCLUDED_IMAGES = new Set(['images/Architecture-banner.png', 'images/Support_Banner.png']);

function walkFiles(baseDir, relPrefix) {
  const fullDir = path.join(baseDir, relPrefix);
  if (!fs.existsSync(fullDir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(fullDir, { withFileTypes: true })) {
    const rel = `${relPrefix}/${entry.name}`;
    if (entry.isDirectory()) out.push(...walkFiles(baseDir, rel));
    else if (entry.isFile() && !EXCLUDED_IMAGES.has(rel)) out.push(rel);
  }
  return out;
}

const runtimeRoots = ['account', 'dist', 'images', 'rules', 'stylelab', 'styles'];
const rootFiles = ['AUTHORS', 'LICENSE', 'manifest.json'].filter(f => fs.existsSync(path.join(root, f)));
const files = [...new Set([...rootFiles, ...runtimeRoots.flatMap(dir => walkFiles(root, dir))])].sort();

const firefoxManifest = structuredClone(manifest);
delete firefoxManifest.key;
delete firefoxManifest.minimum_chrome_version;
delete firefoxManifest.version_name;
firefoxManifest.background = { scripts: ['dist/background.js'] };
firefoxManifest.browser_specific_settings = {
  gecko: {
    id: 'studio-lab@mommies.dev',
    strict_min_version: '140.0',
    data_collection_permissions: {
      required: ['none'],
      optional: ['authenticationInfo', 'personallyIdentifyingInfo']
    }
  },
  gecko_android: {
    strict_min_version: '142.0'
  }
};

const GLOBAL_EXPORTS = new Map([
  ['dist/core.js', 'StudioLabCore'],
  ['dist/core-main.js', 'StudioLabCore'],
  ['dist/answers.js', 'StudioLabAnswers'],
  ['dist/answers-main.js', 'StudioLabAnswerGeneration'],
  ['dist/catalog-schema.js', 'StudioLabCatalogSchema']
]);

function transformFile(rel, raw) {
  if (rel === 'manifest.json') {
    return Buffer.from(JSON.stringify(firefoxManifest, null, 2) + '\n', 'utf8');
  }
  const globalName = GLOBAL_EXPORTS.get(rel);
  if (!globalName && rel !== 'dist/core.js') return raw;
  let src = raw.toString('utf8');
  // Firefox isolated worlds bind top-level var declarations to globalThis instead of the window Xray wrapper.
  if (globalName) {
    const marker = `window.${globalName} = ${globalName}`;
    if (!src.includes(marker)) {
      src += `\nif (typeof window !== "undefined" && typeof ${globalName} !== "undefined" && !window.${globalName}) { ${marker}; }\n`;
    }
  }
  // Clone CustomEvent.detail objects across the isolated-to-MAIN Xray boundary in Firefox.
  if (rel === 'dist/core.js' && !src.includes('cloneInto(init.detail, window)')) {
    src += `\nif (typeof cloneInto === "function" && typeof globalThis !== "undefined" && typeof globalThis.CustomEvent === "function") {
  const _slNativeCE = globalThis.CustomEvent;
  const _slWrappedCE = function(type, init) {
    if (init && typeof init === "object" && "detail" in init && init.detail !== null && typeof init.detail === "object") {
      try { init = Object.assign({}, init, { detail: cloneInto(init.detail, window) }); } catch (_) {}
    }
    return new _slNativeCE(type, init);
  };
  _slWrappedCE.prototype = _slNativeCE.prototype;
  globalThis.CustomEvent = _slWrappedCE;
}\n`;
  }
  return Buffer.from(src, 'utf8');
}

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
  CRC_TABLE[i] = c >>> 0;
}
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosDateTime(date) {
  const year = Math.max(1980, date.getFullYear());
  return {
    modDate: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    modTime: (date.getHours() << 11) | (date.getMinutes() << 5) | Math.floor(date.getSeconds() / 2)
  };
}

if (unpackedDir) {
  fs.rmSync(unpackedDir, { recursive: true, force: true });
  fs.mkdirSync(unpackedDir, { recursive: true });
}

const localParts = [];
const centralParts = [];
let offset = 0;
let jsCount = 0;
for (const rel of files) {
  if (rel.includes('_metadata')) throw new Error(`Refusing to package reserved path: ${rel}`);
  const srcPath = path.join(root, rel);
  const data = transformFile(rel, fs.readFileSync(srcPath));
  if (rel.endsWith('.js')) {
    new vm.Script(data.toString('utf8'), { filename: rel });
    jsCount++;
  }
  if (unpackedDir) {
    const target = path.join(unpackedDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
  }
  const stat = fs.statSync(srcPath);
  const nameBuf = Buffer.from(rel, 'utf8');
  const comp = zlib.deflateRawSync(data, { level: 9 });
  const crc = crc32(data);
  const { modDate, modTime } = dosDateTime(stat.mtime);

  const lfh = Buffer.alloc(30);
  lfh.writeUInt32LE(0x04034b50, 0); lfh.writeUInt16LE(20, 4); lfh.writeUInt16LE(0, 6);
  lfh.writeUInt16LE(8, 8); lfh.writeUInt16LE(modTime, 10); lfh.writeUInt16LE(modDate, 12);
  lfh.writeUInt32LE(crc, 14); lfh.writeUInt32LE(comp.length, 18); lfh.writeUInt32LE(data.length, 22);
  lfh.writeUInt16LE(nameBuf.length, 26); lfh.writeUInt16LE(0, 28);
  localParts.push(lfh, nameBuf, comp);

  const cdh = Buffer.alloc(46);
  cdh.writeUInt32LE(0x02014b50, 0); cdh.writeUInt16LE(20, 4); cdh.writeUInt16LE(20, 6);
  cdh.writeUInt16LE(0, 8); cdh.writeUInt16LE(8, 10); cdh.writeUInt16LE(modTime, 12);
  cdh.writeUInt16LE(modDate, 14); cdh.writeUInt32LE(crc, 16); cdh.writeUInt32LE(comp.length, 20);
  cdh.writeUInt32LE(data.length, 24); cdh.writeUInt16LE(nameBuf.length, 28);
  cdh.writeUInt32LE(offset, 42);
  centralParts.push(cdh, nameBuf);
  offset += lfh.length + nameBuf.length + comp.length;
}

const cdBuf = Buffer.concat(centralParts);
const eocd = Buffer.alloc(22);
eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(files.length, 8);
eocd.writeUInt16LE(files.length, 10); eocd.writeUInt32LE(cdBuf.length, 12);
eocd.writeUInt32LE(offset, 16);

fs.mkdirSync(outDir, { recursive: true });
const xpiName = `Studio.lab-v${version}-firefox.xpi`;
const xpiPath = path.join(outDir, xpiName);
const out = Buffer.concat([...localParts, cdBuf, eocd]);
fs.writeFileSync(xpiPath, out);
const sha256 = crypto.createHash('sha256').update(out).digest('hex');
fs.writeFileSync(path.join(outDir, 'SHA256SUMS-firefox'), `${sha256}  ${xpiName}\n`, 'utf8');
console.log(`Built ${xpiPath}: ${files.length} files, ${out.length} bytes, js=${jsCount}, sha256=${sha256}`);
