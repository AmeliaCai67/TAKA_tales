#!/usr/bin/env node
/**
 * Runtime SVG asset validator.
 *
 * Scope: player character/prop artwork under apps/player/public/characters and
 * content/stories/<chapter>/characters. Taka and pixel-taka are deliberate exceptions and
 * keep their own hand-authored filters; decorative SVGs outside those directories
 * are not scanned.
 *
 * Checks per file:
 *   - XML is basically well-formed (balanced tags, quoted attributes)
 *   - ids are unique and every internal url(#id) / href="#id" resolves
 *   - taka-prefab-edge uses exactly the shared crayon displacement parameters (0.045 / 3 / 2.0)
 *   - taka-prefab-grain is the paper texture (0.82 / 2, alpha 0.16, no Gaussian blur)
 *   - a visible main-body group mounts taka-prefab-edge
 *   - soft-focus / speckle leftovers are gone
 *
 * Plus two pinned hand-authored surfaces:
 *   - apps/player/public/characters/taka.svg: crayon params, edge on .takaBody only,
 *     eye lamp and energy ring kept outside the displacement (see inspectTakaSvg)
 *   - apps/player/index.html: the inline prefab defs match the same parameters
 *
 * Duplicate role files must stay byte-identical.
 *
 * Zero dependencies: run directly with `node scripts/verify-svg-assets.mjs`.
 */
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

export const ROOT = fileURLToPath(new URL('../../../', import.meta.url));

export const RUNTIME_CHARACTER_DIRS = [
  'apps/player/public/characters',
  'content/stories/ch01-wind/characters',
  'content/stories/ch02-whale/characters',
  'content/stories/ch03-rivet/characters',
  'content/stories/ch04-hello757/characters',
  'content/stories/ch05-lost-otter/characters',
];

export const EXEMPT_FILES = [
  'apps/player/public/characters/pixel-taka.svg',
  'apps/player/public/characters/taka.svg',
];

export const DUPLICATE_GROUPS = [
  [
    'content/stories/ch01-wind/characters/oldmachine.svg',
    'content/stories/ch02-whale/characters/oldmachine.svg',
    'content/stories/ch03-rivet/characters/oldmachine.svg',
    'content/stories/ch04-hello757/characters/oldmachine.svg',
  ],
  [
    'content/stories/ch01-wind/characters/seagull.svg',
    'content/stories/ch02-whale/characters/seagull.svg',
  ],
  [
    'content/stories/ch02-whale/characters/r757.svg',
    'content/stories/ch04-hello757/characters/r757.svg',
  ],
];

export const REQUIRE_GRAIN_MOUNT = [
  'apps/player/public/characters/coral-cluster.svg',
  'apps/player/public/characters/coral-cluster-right.svg',
];

export const FORBIDDEN_IDS = [
  'ccA-soften',
  'ccR-soften',
  'ccA-speck',
  'ccR-speck',
];

const EDGE_ID = 'taka-prefab-edge';
const GRAIN_ID = 'taka-prefab-grain';

export const TAKA_FILE = 'apps/player/public/characters/taka.svg';
export const PLAYER_INDEX_FILE = 'apps/player/index.html';

/** Crayon material: stronger displacement and denser grain than the old faint paper look. */
export const EDGE_PIN = { baseFrequency: '0.045', numOctaves: '3', scale: '2.0' };
export const GRAIN_PIN = { baseFrequency: '0.82', numOctaves: '2', alpha: 0.16 };

/** Hand-authored Taka filters (exempt from the prefab contract, pinned individually). */
export const TAKA_FILTER_PINS = {
  'tk-edge': { baseFrequency: '0.045', numOctaves: '3', scale: '3.6' },
  'tk-paint-grain': { baseFrequency: '0.68', numOctaves: '2', scale: '2.8' },
};
export const TAKA_GRAIN_PIN = { id: 'tk-grain', baseFrequency: '0.82', numOctaves: '2', alpha: 0.16 };

const TAKA_EDGE_ID = 'tk-edge';
const TAKA_EYE_CLASSES = ['eyeGlow', 'eyeCrescent', 'eyeHi'];
const TAKA_LEGACY_INK = '#1c313a';
const TAKA_INK = '#3f4845';

const NAME_RE = /^[A-Za-z_][\w:.-]*/;
const ATTR_NAME_RE = /^[A-Za-z_][\w:.-]*/;

/**
 * Minimal XML reader: enough structure for SVG attribute/ID/filter checks.
 * Returns { errors, root } where root is the single document element or null.
 */
export function parseXml(source, file = '<xml>') {
  const errors = [];
  const doc = { name: '#document', attrs: {}, children: [], parent: null };
  let current = doc;
  let rootCount = 0;
  let i = 0;
  const n = source.length;
  const fail = (message, at) => errors.push(`${file}: ${message} (offset ${at})`);

  while (i < n) {
    const lt = source.indexOf('<', i);
    if (lt === -1) {
      if (current === doc && source.slice(i).trim()) fail('text outside root element', i);
      break;
    }
    if (lt > i && current === doc && source.slice(i, lt).trim()) {
      fail('text outside root element', i);
    }

    if (source.startsWith('<!--', lt)) {
      const end = source.indexOf('-->', lt + 4);
      if (end === -1) { fail('unterminated comment', lt); break; }
      i = end + 3;
      continue;
    }
    if (source.startsWith('<![CDATA[', lt)) {
      const end = source.indexOf(']]>', lt + 9);
      if (end === -1) { fail('unterminated CDATA section', lt); break; }
      if (current === doc) fail('CDATA outside root element', lt);
      i = end + 3;
      continue;
    }
    if (source.startsWith('<?', lt)) {
      const end = source.indexOf('?>', lt + 2);
      if (end === -1) { fail('unterminated processing instruction', lt); break; }
      i = end + 2;
      continue;
    }
    if (source.startsWith('<!', lt)) {
      const end = source.indexOf('>', lt + 2);
      if (end === -1) { fail('unterminated declaration', lt); break; }
      i = end + 1;
      continue;
    }

    const closing = source[lt + 1] === '/';
    let p = lt + (closing ? 2 : 1);
    while (p < n && /\s/.test(source[p])) p++;
    const nameMatch = NAME_RE.exec(source.slice(p));
    if (!nameMatch) { fail('invalid tag name', lt); i = lt + 1; continue; }
    const name = nameMatch[0];
    p += name.length;

    const attrs = {};
    let closed = false;
    let selfClosing = false;
    while (p < n) {
      while (p < n && /\s/.test(source[p])) p++;
      if (source[p] === '>') { p++; closed = true; break; }
      if (source[p] === '/' && source[p + 1] === '>') { p += 2; closed = true; selfClosing = true; break; }
      const attrMatch = ATTR_NAME_RE.exec(source.slice(p));
      if (!attrMatch) { fail(`malformed attribute in <${name}>`, p); break; }
      const attrName = attrMatch[0];
      p += attrName.length;
      while (p < n && /\s/.test(source[p])) p++;
      if (source[p] !== '=') { fail(`attribute ${attrName} has no value`, p); break; }
      p++;
      while (p < n && /\s/.test(source[p])) p++;
      const quote = source[p];
      if (quote !== '"' && quote !== "'") { fail(`attribute ${attrName} is not quoted`, p); break; }
      const endQuote = source.indexOf(quote, p + 1);
      if (endQuote === -1) { fail(`unterminated attribute ${attrName}`, p); break; }
      if (Object.hasOwn(attrs, attrName)) fail(`duplicate attribute ${attrName}`, p);
      attrs[attrName] = source.slice(p + 1, endQuote);
      p = endQuote + 1;
    }
    if (!closed) { fail(`unterminated tag <${name}>`, lt); break; }

    if (closing) {
      if (selfClosing) fail(`malformed closing tag </${name}/>`, lt);
      if (current === doc) {
        fail(`unexpected closing tag </${name}>`, lt);
      } else if (current.name !== name) {
        fail(`closing tag </${name}> does not match <${current.name}>`, lt);
        current = current.parent;
      } else {
        current = current.parent;
      }
      i = p;
      continue;
    }

    const node = { name, attrs, children: [], parent: current };
    if (current === doc) {
      rootCount++;
      if (rootCount > 1) fail('multiple root elements', lt);
    }
    current.children.push(node);
    if (!selfClosing) current = node;
    i = p;
  }

  if (current !== doc) fail(`unclosed tag <${current.name}>`, n);
  if (rootCount === 0) fail('missing root element', 0);
  return { errors, root: doc.children[0] || null };
}

export function walk(node, visit, ancestors = []) {
  if (!node) return;
  visit(node, ancestors);
  for (const child of node.children) walk(child, visit, ancestors.concat(node));
}

function parseMatrixValues(values) {
  return (values || '')
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(Number);
}

function hasClass(node, className) {
  return (node.attrs.class || '').split(/\s+/).includes(className);
}

/** Every id referenced through href / url(#…) / aria-*. */
export function collectReferences(source) {
  const references = new Set();
  for (const match of source.matchAll(/\b(?:xlink:)?href\s*=\s*["']#([^"']+)["']/g)) references.add(match[1]);
  for (const match of source.matchAll(/url\(\s*#([^)\s"']+)\s*\)/g)) references.add(match[1]);
  for (const match of source.matchAll(/\baria-(?:labelledby|describedby)\s*=\s*["']([^"']+)["']/g)) {
    for (const token of match[1].trim().split(/\s+/).filter(Boolean)) references.add(token);
  }
  return references;
}

function checkFilterParams(filter, pin, label, errors, file) {
  const turbulence = filter.children.find((node) => node.name === 'feTurbulence');
  const displacement = filter.children.find((node) => node.name === 'feDisplacementMap');
  if (!turbulence) {
    errors.push(`${file}: ${label} has no feTurbulence`);
  } else {
    if (turbulence.attrs.type !== 'fractalNoise') errors.push(`${file}: ${label} feTurbulence type must be fractalNoise`);
    if (turbulence.attrs.baseFrequency !== pin.baseFrequency) errors.push(`${file}: ${label} feTurbulence baseFrequency must be ${pin.baseFrequency}`);
    if (turbulence.attrs.numOctaves !== pin.numOctaves) errors.push(`${file}: ${label} feTurbulence numOctaves must be ${pin.numOctaves}`);
  }
  if (!displacement) {
    errors.push(`${file}: ${label} has no feDisplacementMap`);
  } else if (displacement.attrs.scale !== pin.scale) {
    errors.push(`${file}: ${label} feDisplacementMap scale must be ${pin.scale}`);
  }
}

/**
 * Validate one SVG source. Returns a list of human-readable problems.
 */
export function inspectSvg(source, file = '<inline>') {
  const { errors, root } = parseXml(source, file);
  if (!root) return errors;

  const ids = new Map();
  const filters = new Map();

  walk(root, (node) => {
    const id = node.attrs.id;
    if (id) {
      if (ids.has(id)) errors.push(`${file}: duplicate id #${id}`);
      else ids.set(id, node);
    }
    if (node.name === 'filter' && id) filters.set(id, node);
    if (node.name === 'feGaussianBlur') errors.push(`${file}: feGaussianBlur is forbidden (no soft-focus substitute)`);
    if (id && FORBIDDEN_IDS.includes(id)) errors.push(`${file}: forbidden leftover #${id}`);
  });

  const references = collectReferences(source);
  for (const reference of references) {
    if (!ids.has(reference)) errors.push(`${file}: dangling reference #${reference}`);
  }

  const edge = filters.get(EDGE_ID);
  if (!edge) {
    errors.push(`${file}: missing filter #${EDGE_ID}`);
  } else {
    checkFilterParams(edge, EDGE_PIN, `#${EDGE_ID}`, errors, file);
  }

  const grain = filters.get(GRAIN_ID);
  if (!grain) {
    errors.push(`${file}: missing filter #${GRAIN_ID}`);
  } else {
    const turbulence = grain.children.find((node) => node.name === 'feTurbulence');
    const colorMatrix = grain.children.find((node) => node.name === 'feColorMatrix');
    const composite = grain.children.find((node) => node.name === 'feComposite');
    const blend = grain.children.find((node) => node.name === 'feBlend');
    if (!turbulence) errors.push(`${file}: #${GRAIN_ID} has no feTurbulence`);
    else {
      if (turbulence.attrs.type !== 'fractalNoise') errors.push(`${file}: #${GRAIN_ID} feTurbulence type must be fractalNoise`);
      if (turbulence.attrs.baseFrequency !== GRAIN_PIN.baseFrequency) errors.push(`${file}: #${GRAIN_ID} feTurbulence baseFrequency must be ${GRAIN_PIN.baseFrequency}`);
      if (turbulence.attrs.numOctaves !== GRAIN_PIN.numOctaves) errors.push(`${file}: #${GRAIN_ID} feTurbulence numOctaves must be ${GRAIN_PIN.numOctaves}`);
    }
    if (!colorMatrix) {
      errors.push(`${file}: #${GRAIN_ID} has no feColorMatrix`);
    } else {
      const values = parseMatrixValues(colorMatrix.attrs.values);
      if (values.length !== 20) errors.push(`${file}: #${GRAIN_ID} feColorMatrix needs a 20-value matrix`);
      else {
        const alphaScale = values[18];
        if (!Number.isFinite(alphaScale) || Math.abs(alphaScale - GRAIN_PIN.alpha) > 1e-9) {
          errors.push(`${file}: #${GRAIN_ID} alpha ${alphaScale} must be ${GRAIN_PIN.alpha}`);
        }
      }
    }
    if (!composite) errors.push(`${file}: #${GRAIN_ID} has no feComposite`);
    else {
      if (composite.attrs.operator !== 'in') errors.push(`${file}: #${GRAIN_ID} feComposite operator must be in`);
      if (composite.attrs.in2 !== 'SourceGraphic') errors.push(`${file}: #${GRAIN_ID} feComposite must clip against SourceGraphic`);
    }
    if (!blend) errors.push(`${file}: #${GRAIN_ID} has no feBlend`);
    else if (blend.attrs.mode !== 'multiply') errors.push(`${file}: #${GRAIN_ID} feBlend mode must be multiply`);
  }

  let edgeMounts = 0;
  let grainMounts = 0;
  walk(root, (node, ancestors) => {
    if (ancestors.some((ancestor) => ancestor.name === 'defs')) return;
    const filter = node.attrs.filter || '';
    if (filter.includes(`url(#${EDGE_ID})`)) edgeMounts++;
    if (filter.includes(`url(#${GRAIN_ID})`)) grainMounts++;
  });
  if (edgeMounts === 0) errors.push(`${file}: no visible main-body group mounts #${EDGE_ID}`);

  if (REQUIRE_GRAIN_MOUNT.includes(file) && grainMounts === 0) {
    errors.push(`${file}: main body must also mount #${GRAIN_ID}`);
  }

  return errors;
}

/**
 * Taka keeps hand-authored filters, so it gets its own contract:
 * crayon params, edge displacement only on the body (the eye lamp must stay crisp),
 * and no legacy ink left behind.
 */
export function inspectTakaSvg(source, file = TAKA_FILE) {
  const { errors, root } = parseXml(source, file);
  if (!root) return errors;

  const ids = new Map();
  const filters = new Map();
  walk(root, (node) => {
    const id = node.attrs.id;
    if (id) {
      if (ids.has(id)) errors.push(`${file}: duplicate id #${id}`);
      else ids.set(id, node);
      if (node.name === 'filter') filters.set(id, node);
    }
    if (node.name === 'feGaussianBlur') errors.push(`${file}: feGaussianBlur is forbidden (no soft-focus substitute)`);
    if (id && FORBIDDEN_IDS.includes(id)) errors.push(`${file}: forbidden leftover #${id}`);
  });

  for (const reference of collectReferences(source)) {
    if (!ids.has(reference)) errors.push(`${file}: dangling reference #${reference}`);
  }

  for (const [id, pin] of Object.entries(TAKA_FILTER_PINS)) {
    const filter = filters.get(id);
    if (!filter) errors.push(`${file}: missing filter #${id}`);
    else checkFilterParams(filter, pin, `#${id}`, errors, file);
  }

  const grain = filters.get(TAKA_GRAIN_PIN.id);
  if (!grain) {
    errors.push(`${file}: missing filter #${TAKA_GRAIN_PIN.id}`);
  } else {
    const turbulence = grain.children.find((node) => node.name === 'feTurbulence');
    const colorMatrix = grain.children.find((node) => node.name === 'feColorMatrix');
    const composite = grain.children.find((node) => node.name === 'feComposite');
    const blend = grain.children.find((node) => node.name === 'feBlend');
    if (!turbulence) errors.push(`${file}: #${TAKA_GRAIN_PIN.id} has no feTurbulence`);
    else {
      if (turbulence.attrs.type !== 'fractalNoise') errors.push(`${file}: #${TAKA_GRAIN_PIN.id} feTurbulence type must be fractalNoise`);
      if (turbulence.attrs.baseFrequency !== TAKA_GRAIN_PIN.baseFrequency) errors.push(`${file}: #${TAKA_GRAIN_PIN.id} feTurbulence baseFrequency must be ${TAKA_GRAIN_PIN.baseFrequency}`);
      if (turbulence.attrs.numOctaves !== TAKA_GRAIN_PIN.numOctaves) errors.push(`${file}: #${TAKA_GRAIN_PIN.id} feTurbulence numOctaves must be ${TAKA_GRAIN_PIN.numOctaves}`);
    }
    if (!colorMatrix) errors.push(`${file}: #${TAKA_GRAIN_PIN.id} has no feColorMatrix`);
    else {
      const values = parseMatrixValues(colorMatrix.attrs.values);
      if (values.length !== 20) errors.push(`${file}: #${TAKA_GRAIN_PIN.id} feColorMatrix needs a 20-value matrix`);
      else {
        const alphaScale = values[18];
        if (!Number.isFinite(alphaScale) || Math.abs(alphaScale - TAKA_GRAIN_PIN.alpha) > 1e-9) {
          errors.push(`${file}: #${TAKA_GRAIN_PIN.id} alpha ${alphaScale} must be ${TAKA_GRAIN_PIN.alpha}`);
        }
      }
    }
    if (!composite) errors.push(`${file}: #${TAKA_GRAIN_PIN.id} has no feComposite`);
    else {
      if (composite.attrs.operator !== 'in') errors.push(`${file}: #${TAKA_GRAIN_PIN.id} feComposite operator must be in`);
      if (composite.attrs.in2 !== 'SourceGraphic') errors.push(`${file}: #${TAKA_GRAIN_PIN.id} feComposite must clip against SourceGraphic`);
    }
    if (!blend) errors.push(`${file}: #${TAKA_GRAIN_PIN.id} has no feBlend`);
    else if (blend.attrs.mode !== 'multiply') errors.push(`${file}: #${TAKA_GRAIN_PIN.id} feBlend mode must be multiply`);
  }

  let bodyMounts = 0;
  const eyeClasses = new Set();
  let energyRingInsideEdge = false;
  walk(root, (node, ancestors) => {
    if (ancestors.some((ancestor) => ancestor.name === 'defs')) return;
    const ownEdge = (node.attrs.filter || '').includes(`url(#${TAKA_EDGE_ID})`);
    const insideEdge = ownEdge || ancestors.some((ancestor) => (ancestor.attrs.filter || '').includes(`url(#${TAKA_EDGE_ID})`));

    if (ownEdge && hasClass(node, 'takaBody')) bodyMounts++;
    if (ownEdge && hasClass(node, 'tk-art')) {
      errors.push(`${file}: #${TAKA_EDGE_ID} must sit on the visible .takaBody, not on .tk-art`);
    }
    for (const className of TAKA_EYE_CLASSES) {
      if (!hasClass(node, className)) continue;
      eyeClasses.add(className);
      if (insideEdge) errors.push(`${file}: .${className} must stay outside the #${TAKA_EDGE_ID} subtree`);
    }
    if (hasClass(node, 'taka-energy-ring') && insideEdge) energyRingInsideEdge = true;
  });

  if (bodyMounts !== 1) {
    errors.push(`${file}: visible .takaBody must mount #${TAKA_EDGE_ID} exactly once (found ${bodyMounts})`);
  }
  for (const className of TAKA_EYE_CLASSES) {
    if (!eyeClasses.has(className)) errors.push(`${file}: missing .${className}`);
  }
  if (energyRingInsideEdge) errors.push(`${file}: .taka-energy-ring must stay outside the #${TAKA_EDGE_ID} subtree`);

  if (!source.toLowerCase().includes(TAKA_INK)) {
    errors.push(`${file}: shell ink must be ${TAKA_INK}`);
  }
  if (source.toLowerCase().includes(TAKA_LEGACY_INK)) {
    errors.push(`${file}: legacy ink ${TAKA_LEGACY_INK} must be replaced by ${TAKA_INK}`);
  }

  return errors;
}

function extractFilterBlock(html, id) {
  const match = new RegExp(`<filter id="${id}"[\\s\\S]*?</filter>`).exec(html);
  return match ? match[0] : null;
}

/**
 * The inline prefab filters in index.html are what the static icons and covers use,
 * so they must match the per-file contract byte for byte in parameters.
 */
export function inspectGlobalPrefab(html, file = PLAYER_INDEX_FILE) {
  const errors = [];

  const edge = extractFilterBlock(html, EDGE_ID);
  if (!edge) {
    errors.push(`${file}: missing <filter id="${EDGE_ID}">`);
  } else {
    if (!new RegExp(`<feTurbulence[^>]*baseFrequency="${EDGE_PIN.baseFrequency}"[^>]*numOctaves="${EDGE_PIN.numOctaves}"`).test(edge)) {
      errors.push(`${file}: #${EDGE_ID} feTurbulence must be ${EDGE_PIN.baseFrequency} / ${EDGE_PIN.numOctaves}`);
    }
    if (!new RegExp(`<feDisplacementMap[^>]*scale="${EDGE_PIN.scale}"`).test(edge)) {
      errors.push(`${file}: #${EDGE_ID} feDisplacementMap scale must be ${EDGE_PIN.scale}`);
    }
  }

  const grain = extractFilterBlock(html, GRAIN_ID);
  if (!grain) {
    errors.push(`${file}: missing <filter id="${GRAIN_ID}">`);
  } else {
    if (!new RegExp(`<feTurbulence[^>]*baseFrequency="${GRAIN_PIN.baseFrequency}"[^>]*numOctaves="${GRAIN_PIN.numOctaves}"`).test(grain)) {
      errors.push(`${file}: #${GRAIN_ID} feTurbulence must be ${GRAIN_PIN.baseFrequency} / ${GRAIN_PIN.numOctaves}`);
    }
    const matrix = /<feColorMatrix[^>]*values="([^"]+)"/.exec(grain);
    if (!matrix) errors.push(`${file}: #${GRAIN_ID} has no feColorMatrix`);
    else if (Math.abs((parseMatrixValues(matrix[1])[18] ?? NaN) - GRAIN_PIN.alpha) > 1e-9) {
      errors.push(`${file}: #${GRAIN_ID} alpha must be ${GRAIN_PIN.alpha}`);
    }
    if (!/<feComposite[^>]*operator="in"[^>]*in2="SourceGraphic"/.test(grain) && !/<feComposite[^>]*in2="SourceGraphic"[^>]*operator="in"/.test(grain)) {
      errors.push(`${file}: #${GRAIN_ID} feComposite must clip against SourceGraphic`);
    }
    if (!/<feBlend[^>]*mode="multiply"/.test(grain)) errors.push(`${file}: #${GRAIN_ID} feBlend mode must be multiply`);
  }

  const ui = extractFilterBlock(html, 'handDrawnEdge');
  if (!ui) {
    errors.push(`${file}: missing <filter id="handDrawnEdge">`);
  } else if (!/<feTurbulence[^>]*baseFrequency="0\.035"[^>]*numOctaves="3"/.test(ui) || !/<feDisplacementMap[^>]*scale="1\.6"/.test(ui)) {
    errors.push(`${file}: handDrawnEdge must keep 0.035 / 3 / 1.6`);
  }

  return errors;
}

export function listRuntimeSvgFiles(root = ROOT) {
  const files = [];
  for (const dir of RUNTIME_CHARACTER_DIRS) {
    const absolute = path.join(root, dir);
    if (!existsSync(absolute)) continue;
    for (const entry of readdirSync(absolute, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.svg')) continue;
      const relative = path.posix.join(dir, entry.name);
      if (!EXEMPT_FILES.includes(relative)) files.push(relative);
    }
  }
  return files.sort();
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * Validate every runtime SVG in the worktree.
 * Returns { files, errors, duplicates }.
 */
export function validateAssets(root = ROOT) {
  const errors = [];
  for (const dir of RUNTIME_CHARACTER_DIRS) {
    if (!existsSync(path.join(root, dir))) errors.push(`${dir}: missing runtime character directory`);
  }
  const files = listRuntimeSvgFiles(root);
  if (files.length === 0) errors.push('no runtime character SVGs found');

  const cache = new Map();
  for (const file of files) {
    const absolute = path.join(root, file);
    if (!existsSync(absolute)) {
      errors.push(`${file}: missing file`);
      continue;
    }
    const source = readFileSync(absolute, 'utf8');
    cache.set(file, { source, bytes: Buffer.from(source, 'utf8') });
    errors.push(...inspectSvg(source, file));
  }

  const takaPath = path.join(root, TAKA_FILE);
  if (!existsSync(takaPath)) {
    errors.push(`${TAKA_FILE}: missing file`);
  } else {
    errors.push(...inspectTakaSvg(readFileSync(takaPath, 'utf8'), TAKA_FILE));
  }

  const indexPath = path.join(root, PLAYER_INDEX_FILE);
  if (!existsSync(indexPath)) {
    errors.push(`${PLAYER_INDEX_FILE}: missing file`);
  } else {
    errors.push(...inspectGlobalPrefab(readFileSync(indexPath, 'utf8'), PLAYER_INDEX_FILE));
  }

  const duplicates = [];
  const duplicateGroups = DUPLICATE_GROUPS.map((group) => ({ group, required: true }));
  for (const { group, required } of duplicateGroups) {
    let baseline = null;
    for (const file of group) {
      const absolute = path.join(root, file);
      if (!existsSync(absolute)) {
        if (required) errors.push(`${file}: missing duplicate-group member`);
        continue;
      }
      const entry = cache.get(file) || { bytes: readFileSync(absolute) };
      const hash = sha256(entry.bytes);
      if (!baseline) baseline = { file, hash };
      else if (baseline.hash !== hash) errors.push(`duplicate group differs: ${baseline.file} vs ${file}`);
    }
    duplicates.push({ group, hash: baseline ? baseline.hash : null });
  }

  for (const group of DUPLICATE_GROUPS) {
    const missing = group.filter((file) => !files.includes(file));
    if (missing.length) errors.push(`duplicate-group member not scanned: ${missing.join(', ')}`);
  }

  return { files, errors, duplicates };
}

function isCli() {
  return process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
}

if (isCli()) {
  const { files, errors } = validateAssets();
  if (errors.length) {
    console.error(`SVG asset check failed (${errors.length} problem${errors.length === 1 ? '' : 's'}):`);
    for (const error of errors) console.error(`  - ${error}`);
    process.exitCode = 1;
  } else {
    console.log(`SVG asset check passed: ${files.length} runtime character/prop files.`);
  }
}
