import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHandler } from '../server.mjs';
import { pullRemote, pushRemote } from '../../packages/core/src/sync.js';

const lib = (n) => ({ lib: 'Test', cats: [{ id: 1, name: 'Roman', parent: 0 }], books: Array.from({ length: n }, (_, i) => ({ id: i + 1, titre: 'Livre ' + (i + 1) })), users: [] });

async function start(opts = {}) {
  const tmp = await mkdtemp(join(tmpdir(), 'biblio-'));
  const dist = join(tmp, 'dist'), dataDir = join(tmp, 'data');
  await mkdir(join(dist, 'src'), { recursive: true });
  await writeFile(join(dist, 'index.html'), '<!doctype html><title>Biblio</title>');
  await writeFile(join(dist, 'sw.js'), '// sw');
  await writeFile(join(dist, 'src', 'main.js'), 'export {}');
  await writeFile(join(tmp, 'secret.txt'), 'secret');
  const server = createServer(createHandler({ dist, dataDir, ...opts }));
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base, dataDir,
    url: (p) => base + p,
    close: async () => { await new Promise((ok) => server.close(ok)); await rm(tmp, { recursive: true, force: true }); },
  };
}

test('serveur : fichiers statiques, page unique, en-têtes de cache, pas de sortie de dist/', async (t) => {
  const s = await start();
  t.after(s.close);
  let r = await fetch(s.url('/'));
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /text\/html/);
  assert.equal(r.headers.get('cache-control'), 'no-cache');
  r = await fetch(s.url('/src/main.js'));
  assert.match(r.headers.get('content-type'), /javascript/);
  assert.equal(r.headers.get('cache-control'), null);
  assert.equal((await fetch(s.url('/sw.js'))).headers.get('cache-control'), 'no-cache');
  assert.match(await (await fetch(s.url('/catalogue'))).text(), /Biblio/); // repli sur index.html
  assert.equal((await fetch(s.url('/absent.js'))).status, 404);
  assert.equal((await fetch(s.url('/%2e%2e/secret.txt'))).status, 404);
  assert.equal((await fetch(s.url('/%E0%A4%A'))).status, 400);
});

test('serveur : bibliothèque vide, enregistrement, relecture, fichier sur disque', async (t) => {
  const s = await start();
  t.after(s.close);
  assert.deepEqual(await (await fetch(s.url('/api/state'))).json(), { version: 0, state: null });
  const put = (body) => fetch(s.url('/api/state'), { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  let r = await put({ baseVersion: 0, state: lib(3) });
  assert.equal(r.status, 200);
  assert.deepEqual(await r.json(), { version: 1 });
  const got = await (await fetch(s.url('/api/state'))).json();
  assert.equal(got.version, 1);
  assert.equal(got.state.books.length, 3);
  const disk = JSON.parse(await readFile(join(s.dataDir, 'biblio.json'), 'utf8'));
  assert.equal(disk.version, 1);
  assert.equal(disk.state.books.length, 3);
  // Le deuxième enregistrement garde le précédent dans biblio.prev.json.
  assert.equal((await put({ baseVersion: 1, state: lib(4) })).status, 200);
  const prev = JSON.parse(await readFile(join(s.dataDir, 'biblio.prev.json'), 'utf8'));
  assert.equal(prev.state.books.length, 3);
  // Requêtes invalides.
  assert.equal((await put({ baseVersion: 2, state: { books: 'non' } })).status, 400);
  assert.equal((await fetch(s.url('/api/state'), { method: 'PUT', body: '{oups' })).status, 400);
  assert.equal((await fetch(s.url('/api/state'), { method: 'DELETE' })).status, 405);
  assert.equal((await fetch(s.url('/api/autre'))).status, 404);
  assert.deepEqual(await (await fetch(s.url('/api/health'))).json(), { ok: true });
});

test('serveur : un envoi basé sur une version dépassée est refusé (409) sans rien écraser', async (t) => {
  const s = await start();
  t.after(s.close);
  const put = (body) => fetch(s.url('/api/state'), { method: 'PUT', body: JSON.stringify(body) });
  await put({ baseVersion: 0, state: lib(1) }); // appareil A → version 1
  await put({ baseVersion: 1, state: lib(2) }); // appareil A → version 2
  const r = await put({ baseVersion: 1, state: lib(9) }); // appareil B, resté sur la version 1
  assert.equal(r.status, 409);
  const j = await r.json();
  assert.equal(j.version, 2);
  assert.equal(j.state.books.length, 2);
  assert.equal((await (await fetch(s.url('/api/state'))).json()).state.books.length, 2);
});

test('serveur : envois simultanés, un seul gagne', async (t) => {
  const s = await start();
  t.after(s.close);
  const put = (n) => fetch(s.url('/api/state'), { method: 'PUT', body: JSON.stringify({ baseVersion: 0, state: lib(n) }) });
  const codes = (await Promise.all([put(1), put(2), put(3)])).map((r) => r.status).sort();
  assert.deepEqual(codes, [200, 409, 409]);
});

test('serveur : taille limitée, fichier de données corrompu jamais écrasé', async (t) => {
  const s = await start({ maxBytes: 200 });
  t.after(s.close);
  const r = await fetch(s.url('/api/state'), { method: 'PUT', body: JSON.stringify({ baseVersion: 0, state: lib(50) }) }).catch(() => null);
  assert.ok(!r || r.status === 413);
  const s2 = await start();
  t.after(s2.close);
  await mkdir(s2.dataDir, { recursive: true });
  await writeFile(join(s2.dataDir, 'biblio.json'), '{corrompu');
  assert.equal((await fetch(s2.url('/api/state'))).status, 500);
  assert.equal((await fetch(s2.url('/api/state'), { method: 'PUT', body: JSON.stringify({ baseVersion: 0, state: lib(1) }) })).status, 500);
  assert.equal(await readFile(join(s2.dataDir, 'biblio.json'), 'utf8'), '{corrompu');
});

test('synchronisation : pullRemote / pushRemote contre le vrai serveur', async (t) => {
  const s = await start();
  t.after(s.close);
  const opts = { url: s.url('/api/state') };
  assert.deepEqual(await pullRemote(fetch, opts), { status: 'ok', version: 0, state: null });
  assert.deepEqual(await pushRemote(fetch, lib(2), 0, opts), { status: 'ok', version: 1 });
  const c = await pushRemote(fetch, lib(5), 0, opts);
  assert.equal(c.status, 'conflict');
  assert.equal(c.version, 1);
  assert.equal(c.state.books.length, 2);
  const p = await pullRemote(fetch, opts);
  assert.equal(p.version, 1);
  assert.equal(p.state.books.length, 2);
});

test('synchronisation : sans serveur Biblio (statique), hors ligne, page HTML', async () => {
  const resp = (status, body, type = 'application/json') => async () => new Response(body, { status, headers: { 'Content-Type': type } });
  assert.deepEqual(await pullRemote(resp(404, 'Not found', 'text/html')), { status: 'absent' });
  assert.deepEqual(await pullRemote(resp(200, '<!doctype html>', 'text/html')), { status: 'absent' });
  assert.deepEqual(await pullRemote(resp(502, 'Bad gateway', 'text/html')), { status: 'offline' });
  assert.deepEqual(await pullRemote(async () => { throw new TypeError('Failed to fetch'); }), { status: 'offline' });
  assert.deepEqual(await pushRemote(async () => { throw new TypeError('Failed to fetch'); }, lib(1), 0), { status: 'offline' });
  assert.deepEqual(await pushRemote(resp(413, '{"error":"trop gros"}'), lib(1), 0), { status: 'toolarge' });
});
