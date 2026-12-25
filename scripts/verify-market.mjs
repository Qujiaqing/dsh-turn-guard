#!/usr/bin/env node
/**
 * Validate market/index.json against the plugin-index format DSH reads.
 *
 * Checks: format version, localized title/description, per-plugin identity,
 * dist-tags newest version, every listed version's source and engines range,
 * and that the package name matches package.json.
 *
 * Run: npm run market:verify
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const indexPath = path.join(root, 'market', 'index.json');
const pkgPath = path.join(root, 'package.json');

/** @type {string[]} */
const problems = [];
/** @type {string[]} */
const notes = [];

/**
 * @param {boolean} condition
 * @param {string} message
 */
function require_(condition, message) {
  if (!condition) problems.push(message);
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isLocalized(value) {
  return typeof value === 'object'
    && value !== null
    && typeof /** @type {any} */ (value).zh === 'string'
    && typeof /** @type {any} */ (value).en === 'string';
}

if (!fs.existsSync(indexPath)) {
  console.error(`missing ${path.relative(root, indexPath)}`);
  process.exit(1);
}

const index = JSON.parse(fs.readFileSync(indexPath, 'utf8'));
const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));

require_(index.format === 1, 'index.format must be 1');
require_(isLocalized(index.title), 'index.title needs zh and en strings');
require_(isLocalized(index.description), 'index.description needs zh and en strings');
require_(Array.isArray(index.plugins) && index.plugins.length > 0, 'index.plugins must be a non-empty array');

const categories = index.metadata?.categories ?? {};
for (const [key, value] of Object.entries(categories)) {
  require_(isLocalized(/** @type {any} */ (value).title), `category "${key}" needs a localized title`);
}

for (const plugin of index.plugins ?? []) {
  const label = plugin.name ?? '<unnamed>';
  require_(typeof plugin.name === 'string' && plugin.name.length > 0, 'plugin.name must be a string');
  require_(isLocalized(plugin.title), `${label}: title needs zh and en`);
  require_(isLocalized(plugin.description), `${label}: description needs zh and en`);
  require_(typeof plugin.author === 'string' && plugin.author.length > 0, `${label}: author is required`);

  const category = plugin.metadata?.category;
  require_(
    typeof category === 'string' && Object.prototype.hasOwnProperty.call(categories, category),
    `${label}: metadata.category "${category}" is not declared in metadata.categories`,
  );

  const latest = plugin['dist-tags']?.latest;
  require_(typeof latest === 'string', `${label}: dist-tags.latest is required`);

  const versions = Array.isArray(plugin.versions) ? plugin.versions : [];
  require_(versions.length > 0, `${label}: versions must be a non-empty array`);
  require_(
    versions.some((v) => v.version === latest),
    `${label}: dist-tags.latest "${latest}" does not appear in versions`,
  );

  for (const entry of versions) {
    require_(typeof entry.version === 'string', `${label}: a version entry has no version string`);
    require_(
      typeof entry.publishTimestamp === 'number' && Number.isInteger(entry.publishTimestamp),
      `${label}@${entry.version}: publishTimestamp must be an integer`,
    );
    require_(
      entry.source?.type === 'npm',
      `${label}@${entry.version}: source.type must be "npm" for a published package`,
    );
    require_(
      typeof entry.engines?.dsh === 'string' && entry.engines.dsh.length > 0,
      `${label}@${entry.version}: engines.dsh range is required`,
    );
  }

  // The newest listed version should match the package manifest version.
  require_(
    latest === pkg.version,
    `${label}: dist-tags.latest "${latest}" does not match package.json version "${pkg.version}"`,
  );
  require_(
    plugin.name === pkg.name,
    `${label}: plugin.name does not match package.json name "${pkg.name}"`,
  );
  notes.push(`${label}@${latest} ok`);
}

require_(
  typeof pkg.engines?.dsh === 'string',
  'package.json must declare engines.dsh so the market can match this host',
);

if (problems.length > 0) {
  console.error(`market/index.json has ${problems.length} problem(s):`);
  for (const problem of problems) console.error(`  ✗ ${problem}`);
  process.exit(1);
}

console.log('✓ market/index.json is valid');
for (const note of notes) console.log(`  · ${note}`);
console.log(`  · engines.dsh = ${pkg.engines.dsh}`);
