'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const SRC = path.join(ROOT, 'plugins');
const OUT = path.join(ROOT, 'packages');
const INDEX = path.join(ROOT, 'index.json');
const PACKS = path.join(ROOT, 'packs');
const THEMES = path.join(ROOT, 'themes');
const NAME_RE = /^[a-z0-9][a-z0-9_-]*$/;
const VERSION_RE = /^\d+\.\d+\.\d+$/;
const ALLOWED = /^(plugin\.json|home\.json|(widgets|pages|lang)\/[a-z0-9][a-z0-9_.-]*\.json)$/;
const IGNORED = /^(README\.md|screenshot[a-z0-9_-]*\.png)$/i;
const MAX_PACKAGE = 1024 * 1024;
const MAX_THEME = 900 * 1024;
const THEME_KEYS = ['id', 'name', 'description', 'author', 'version', 'engine', 'tags', 'style', 'palette', 'font', 'gradient', 'background'];

function arg(name) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
}

class Problems {
  constructor() { this.list = []; }
  add(where, msg) { this.list.push(where + ': ' + msg); }
  get count() { return this.list.length; }
}

class DockValidator {
  constructor(dir) {
    this.validate = null;
    if (!dir) return;
    const app = path.resolve(dir);
    process.env.DOCK_PLUGINS_DIR = process.env.DOCK_PLUGINS_DIR || path.join(ROOT, '.no-plugins');
    process.env.DOCK_OFFICIAL_PLUGINS_DIR = process.env.DOCK_OFFICIAL_PLUGINS_DIR || path.join(ROOT, '.no-plugins');
    process.env.LOG_LEVEL = 'error';
    this.validate = require(path.join(app, 'server', 'shapes')).validate;
    const themes = path.join(app, 'server', 'themes');
    this.themes = {
      palette: require(path.join(themes, 'palette')),
      color: require(path.join(themes, 'color')),
      fonts: require(path.join(themes, 'fonts')),
      extras: require(path.join(themes, 'extras')),
      registry: require(path.join(themes, 'styles')).registry,
      angles: require(path.join(themes, 'engine')).ANGLES
    };
  }
  check(def, id, ctx) { return this.validate ? this.validate(def, id, ctx) : []; }
}

function readFiles(dir, problems, where) {
  const files = {};
  (function walk(rel) {
    fs.readdirSync(path.join(dir, rel), { withFileTypes: true }).sort(function (a, b) { return a.name < b.name ? -1 : 1; }).forEach(function (d) {
      const r = rel ? rel + '/' + d.name : d.name;
      if (d.isDirectory()) return walk(r);
      if (IGNORED.test(r)) return;
      if (!ALLOWED.test(r)) { problems.add(where, 'file non ammesso nel market: ' + r + ' (solo plugin.json, home.json, widgets/, pages/, lang/)'); return; }
      try { files[r] = JSON.parse(fs.readFileSync(path.join(dir, r), 'utf8')); } catch (e) { problems.add(where + '/' + r, 'JSON non valido: ' + e.message); }
    });
  })('');
  return files;
}

function checkManifest(m, id, problems) {
  const where = id + '/plugin.json';
  if (!m) { problems.add(id, 'manca plugin.json'); return; }
  if (m.id !== id) problems.add(where, '"id" deve essere "' + id + '", come la cartella');
  ['name', 'description', 'author'].forEach(function (k) { if (typeof m[k] !== 'string' || !m[k].trim()) problems.add(where, '"' + k + '" mancante'); });
  if (!VERSION_RE.test(m.version || '')) problems.add(where, '"version" deve essere nel formato 1.0.0');
  if (!/^>=\s*\d+\.\d+\.\d+$/.test(m.engine || '')) problems.add(where, '"engine" deve essere nel formato ">=2.2.0"');
  if (m.type === 'pack') problems.add(where, 'i pacchetti di plugin non vanno nel market');
  const http = m.permissions && m.permissions.http;
  if (http !== undefined && (!Array.isArray(http) || http.some(function (h) { return typeof h !== 'string' || !/^[a-z0-9.-]+(:\d+)?$/.test(h); }))) {
    problems.add(where, '"permissions.http" deve elencare siti come "api.esempio.com"');
  }
}

function firstIcon(files) {
  const w = Object.keys(files).filter(function (n) { return /^widgets\//.test(n); }).map(function (n) { return files[n]; })[0];
  return (w && w.icon) || 'apps';
}

function readPacks(entries, problems) {
  if (!fs.existsSync(PACKS)) return [];
  const ids = entries.map(function (e) { return e.id; });
  const seen = {};
  return fs.readdirSync(PACKS).filter(function (f) { return /\.json$/.test(f); }).sort().map(function (f) {
    const where = 'packs/' + f;
    let p;
    try { p = JSON.parse(fs.readFileSync(path.join(PACKS, f), 'utf8')); } catch (e) { problems.add(where, 'JSON non valido: ' + e.message); return null; }
    const id = f.replace(/\.json$/, '');
    if (!p || p.id !== id) problems.add(where, '"id" deve essere "' + id + '", come il nome del file');
    if (!NAME_RE.test(id)) problems.add(where, 'nome non valido: minuscole, numeri, - e _');
    if (ids.indexOf(id) >= 0) problems.add(where, 'esiste già un plugin "' + id + '": un pack deve avere un nome diverso');
    ['name', 'description', 'author'].forEach(function (k) { if (!p || typeof p[k] !== 'string' || !p[k].trim()) problems.add(where, '"' + k + '" mancante'); });
    const inc = p && Array.isArray(p.includes) ? p.includes : [];
    if (inc.length < 2) problems.add(where, 'un pack deve includere almeno 2 plugin');
    inc.forEach(function (n) {
      if (ids.indexOf(n) < 0) problems.add(where, 'plugin "' + n + '" non trovato in plugins/');
      if (seen[n]) problems.add(where, '"' + n + '" è già nel pack ' + seen[n]);
      seen[n] = id;
    });
    if (!p) return null;
    return { id: id, name: p.name, description: p.description, author: p.author, icon: p.icon || 'apps', tags: Array.isArray(p.tags) ? p.tags : [], includes: inc };
  }).filter(Boolean);
}

function readThemes(validator, problems) {
  if (!fs.existsSync(THEMES)) return { entries: [], packages: {} };
  const t = validator.themes;
  const entries = [];
  const packages = {};
  fs.readdirSync(THEMES).filter(function (f) { return /\.json$/.test(f); }).sort().forEach(function (f) {
    const where = 'themes/' + f;
    const id = f.replace(/\.json$/, '');
    let src;
    try { src = JSON.parse(fs.readFileSync(path.join(THEMES, f), 'utf8')); } catch (e) { problems.add(where, 'JSON non valido: ' + e.message); return; }
    if (!src || typeof src !== 'object' || Array.isArray(src)) { problems.add(where, 'deve essere un oggetto'); return; }
    if (src.id !== id) problems.add(where, '"id" deve essere "' + id + '", come il nome del file');
    if (!NAME_RE.test(id) || id.length > 36) problems.add(where, 'nome non valido: minuscole, numeri, - e _ (al massimo 36 caratteri)');
    Object.keys(src).forEach(function (k) { if (THEME_KEYS.indexOf(k) < 0) problems.add(where, 'campo non ammesso: ' + k); });
    ['name', 'description', 'author'].forEach(function (k) { if (typeof src[k] !== 'string' || !src[k].trim()) problems.add(where, '"' + k + '" mancante'); });
    if (typeof src.name === 'string' && src.name.length > 40) problems.add(where, '"name" al massimo 40 caratteri');
    if (!VERSION_RE.test(src.version || '')) problems.add(where, '"version" deve essere nel formato 1.0.0');
    if (src.tags !== undefined && (!Array.isArray(src.tags) || src.tags.some(function (x) { return typeof x !== 'string' || !/^[a-z0-9-]{1,20}$/.test(x); }))) problems.add(where, '"tags" deve essere una lista di parole minuscole');
    if (t) {
      const pal = t.palette.clean(src.palette);
      if (!pal) problems.add(where, '"palette" deve avere i ' + t.palette.IDS.length + ' colori #rrggbb: ' + t.palette.IDS.join(', '));
      else {
        const c = function (a, b) { return t.color.contrast(t.color.parse(pal[a]).rgb, t.color.parse(pal[b]).rgb); };
        if (c('bg', 'text') < 4.5) problems.add(where, 'il testo si legge male sullo sfondo (contrasto ' + c('bg', 'text').toFixed(1) + ', serve almeno 4.5)');
        if (c('surface', 'text') < 4.5) problems.add(where, 'il testo si legge male sui riquadri (contrasto ' + c('surface', 'text').toFixed(1) + ', serve almeno 4.5)');
      }
      if (!t.registry.has(src.style)) problems.add(where, '"style" sconosciuto: ' + src.style);
      if (src.font !== undefined && (!src.font || src.font.id === 'custom' || !t.fonts.find(src.font.id))) problems.add(where, '"font" deve essere uno dei font di sistema (' + t.fonts.FONTS.map(function (x) { return x.id; }).join(', ') + '): i font importati non vanno nel market');
      if (src.gradient !== undefined) {
        const g = src.gradient;
        if (!g || !t.color.isHex(g.to) || !t.angles[g.angle || 'down'] || (g.amount !== undefined && !(g.amount >= 10 && g.amount <= 100))) problems.add(where, '"gradient" deve avere "to" (#rrggbb), "angle" (down, up, right, diagonal) e "amount" (10-100)');
      }
      if (src.background !== undefined) {
        const b = src.background;
        const m = /^data:image\/[a-z0-9.+-]+;base64,([A-Za-z0-9+\/]+=*)$/.exec(b && b.data || '');
        const buf = m ? Buffer.from(m[1], 'base64') : null;
        const kind = buf ? t.extras.Magic.detect(buf) : null;
        if (!buf || !kind || kind.kind !== 'image') problems.add(where, '"background.data" deve essere un\'immagine .jpg, .png, .gif o .webp in base64');
        else if (buf.length > t.extras.LIMITS.image) problems.add(where, 'l\'immagine pesa troppo (massimo ' + Math.round(t.extras.LIMITS.image / 1024) + ' KB)');
        if (b && b.opacity !== undefined && !(b.opacity >= 0 && b.opacity <= 100)) problems.add(where, '"background.opacity" va da 0 a 100');
      }
    }
    const text = JSON.stringify({ format: 1, theme: src });
    if (text.length > MAX_THEME) problems.add(where, 'tema troppo grande (max 900 KB)');
    const file = id + '-' + src.version + '.vdt.json';
    packages[file] = text;
    const pal = src.palette || {};
    entries.push({
      id: id, name: src.name, description: src.description, author: src.author, version: src.version, tags: src.tags || [],
      style: src.style, sw: [pal.bg, pal.surface, pal.accent], font: src.font ? src.font.id : null, gradient: !!src.gradient, background: !!src.background,
      url: 'packages/' + file, sha256: crypto.createHash('sha256').update(text).digest('hex'), size: text.length
    });
  });
  return { entries: entries, packages: packages };
}

function build(dockDir) {
  const problems = new Problems();
  const validator = new DockValidator(dockDir);
  const ids = fs.readdirSync(SRC, { withFileTypes: true }).filter(function (d) { return d.isDirectory(); }).map(function (d) { return d.name; }).sort();
  const packages = {};
  const entries = [];
  ids.forEach(function (id) {
    if (!NAME_RE.test(id)) { problems.add(id, 'nome della cartella non valido: minuscole, numeri, - e _'); return; }
    const files = readFiles(path.join(SRC, id), problems, id);
    const m = files['plugin.json'];
    checkManifest(m, id, problems);
    if (!m) return;
    const ctx = { plugin: id, permissions: m.permissions || {} };
    const widgets = Object.keys(files).filter(function (n) { return /^widgets\//.test(n); });
    const pages = Object.keys(files).filter(function (n) { return /^pages\//.test(n); });
    if (!widgets.length && !pages.length) problems.add(id, 'serve almeno un widget o una pagina');
    widgets.forEach(function (n) {
      validator.check(files[n], n.replace(/^widgets\//, '').replace(/\.json$/, ''), ctx).forEach(function (p) { problems.add(id + '/' + n, p); });
    });
    const text = JSON.stringify({ format: 1, files: files });
    if (text.length > MAX_PACKAGE) problems.add(id, 'pacchetto troppo grande (max 1 MB)');
    const file = id + '-' + m.version + '.vdp.json';
    packages[file] = text;
    entries.push({
      id: id, name: m.name, description: m.description, author: m.author, version: m.version, engine: m.engine,
      platforms: Array.isArray(m.platforms) ? m.platforms : ['windows', 'linux'], tags: Array.isArray(m.tags) ? m.tags : [],
      permissions: m.permissions || {}, icon: m.icon || firstIcon(files), widgets: widgets.length, pages: pages.length,
      url: 'packages/' + file, sha256: crypto.createHash('sha256').update(text).digest('hex'), size: text.length
    });
  });
  const packs = readPacks(entries, problems);
  const themes = readThemes(validator, problems);
  Object.keys(themes.packages).forEach(function (f) { packages[f] = themes.packages[f]; });
  const body = { format: 1, plugins: entries };
  if (packs.length) body.packs = packs;
  if (themes.entries.length) body.themes = themes.entries;
  const index = JSON.stringify(body, null, 2) + '\n';
  return { problems: problems, packages: packages, index: index, entries: entries, packs: packs, themes: themes.entries };
}

function main() {
  const check = process.argv.indexOf('--check') >= 0;
  const r = build(arg('--dock') || process.env.DOCK_APP);
  if (r.problems.count) {
    console.error('Problemi:\n  ' + r.problems.list.join('\n  '));
    process.exit(1);
  }
  if (check) {
    const stale = [];
    if (!fs.existsSync(INDEX) || fs.readFileSync(INDEX, 'utf8') !== r.index) stale.push('index.json');
    Object.keys(r.packages).forEach(function (f) {
      const p = path.join(OUT, f);
      if (!fs.existsSync(p) || fs.readFileSync(p, 'utf8') !== r.packages[f]) stale.push('packages/' + f);
    });
    (fs.existsSync(OUT) ? fs.readdirSync(OUT) : []).forEach(function (f) { if (!r.packages[f]) stale.push('packages/' + f + ' (da togliere)'); });
    if (stale.length) {
      console.error('Da rigenerare con "node scripts/build.js":\n  ' + stale.join('\n  '));
      process.exit(1);
    }
    console.log('Market a posto: ' + r.entries.length + ' plugin, ' + r.packs.length + ' pack, ' + r.themes.length + ' temi');
    return;
  }
  fs.mkdirSync(OUT, { recursive: true });
  fs.readdirSync(OUT).forEach(function (f) { if (!r.packages[f]) fs.unlinkSync(path.join(OUT, f)); });
  Object.keys(r.packages).forEach(function (f) { fs.writeFileSync(path.join(OUT, f), r.packages[f]); });
  fs.writeFileSync(INDEX, r.index);
  r.entries.forEach(function (e) { console.log('ok  ' + e.id + ' ' + e.version + '  (' + e.widgets + ' widget, ' + e.size + ' byte)'); });
  r.packs.forEach(function (p) { console.log('ok  pack ' + p.id + '  (' + p.includes.join(', ') + ')'); });
  r.themes.forEach(function (t) { console.log('ok  tema ' + t.id + ' ' + t.version + '  (' + t.size + ' byte)'); });
}

main();
