// Garde-fous sur la configuration du dépôt : évite qu’un package.json écrasé casse la CI et le déploiement
// sans que personne ne s’en aperçoive (c’est arrivé en novembre 2026).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const json = (p) => JSON.parse(readFileSync(join(root, p), 'utf8'));

test('package.json racine : c’est bien celui du monorepo', () => {
  const pkg = json('package.json');
  assert.equal(pkg.name, 'biblio-monorepo');
  for (const s of ['build', 'start', 'dev', 'test', 'test:e2e', 'check']) assert.ok(pkg.scripts?.[s], `script npm « ${s} » manquant`);
  assert.match(pkg.scripts.build, /scripts\/build\.mjs/);
});

test('les paquets gardent leur propre package.json', () => {
  assert.equal(json('apps/web/package.json').name, '@biblio/web');
  assert.equal(json('packages/core/package.json').name, '@biblio/core');
});

test('la version de Node est la même partout', () => {
  const engines = json('package.json').engines.node; // « >=22 »
  const major = engines.match(/\d+/)[0];
  const netlify = readFileSync(join(root, 'netlify.toml'), 'utf8').match(/NODE_VERSION = "(\d+)"/)[1];
  const ci = readFileSync(join(root, '.github/workflows/pages.yml'), 'utf8').match(/node-version: (\d+)/)[1];
  const docker = readFileSync(join(root, 'Dockerfile'), 'utf8').match(/FROM node:(\d+)/)[1];
  assert.deepEqual({ netlify, ci, docker }, { netlify: major, ci: major, docker: major });
});
