// Serveur Biblio : sert le site construit (dist/) et enregistre la bibliothèque dans un fichier JSON,
// pour qu’elle soit partagée entre tous les appareils (PC, téléphone…) au lieu de rester dans chaque navigateur.
// Aucune dépendance : uniquement Node.js (>= 20).
//
//   GET  /api/state   → { version, state }   (state = null tant que rien n’a été enregistré)
//   PUT  /api/state   ← { baseVersion, state } → { version } ; 409 + { version, state } si un autre appareil
//                       a enregistré depuis baseVersion (rien n’est écrasé sans que l’utilisateur le décide)
//   GET  /api/health  → { ok: true }
//
// Variables d’environnement : PORT (8080), HOST (0.0.0.0), DATA_DIR (./data), DIST_DIR (../dist).
// HTTPS (facultatif, nécessaire pour la caméra en direct) : TLS_CERT et TLS_KEY (fichiers PEM), HTTPS_PORT (8443).
// Le certificat est relu toutes les 12 h : un renouvellement est pris en compte sans redémarrer.
// Fichiers écrits dans DATA_DIR : biblio.json (la bibliothèque) et biblio.prev.json (l’enregistrement précédent).
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { readFileSync } from 'node:fs';
import { readFile, writeFile, rename, copyFile, stat, mkdir } from 'node:fs/promises';
import { join, extname, dirname, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};
// Le service worker, la page et le manifeste doivent toujours être revalidés pour que les mises à jour arrivent.
const NO_CACHE = new Set(['/sw.js', '/index.html', '/manifest.webmanifest']);

const isState = (s) => !!s && typeof s === 'object' && !Array.isArray(s) && Array.isArray(s.books) && Array.isArray(s.cats);

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function sendJson(res, status, body) {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(data) });
  res.end(data);
}

function readBody(req, maxBytes) {
  return new Promise((ok, ko) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > maxBytes) { ko(new HttpError(413, 'Bibliothèque trop volumineuse')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', ko);
  });
}

/** Stockage de la bibliothèque dans un fichier JSON, écrit de façon atomique et une écriture à la fois. */
export function createStore(dataDir) {
  const file = join(dataDir, 'biblio.json');
  const prev = join(dataDir, 'biblio.prev.json');
  let current = null; // { version, state } en mémoire après la première lecture
  let queue = Promise.resolve();

  async function read() {
    if (current) return current;
    try {
      const j = JSON.parse(await readFile(file, 'utf8'));
      current = { version: Number.isInteger(j.version) ? j.version : 0, state: isState(j.state) ? j.state : null };
    } catch (e) {
      // Fichier illisible : on refuse de servir plutôt que de risquer de l’écraser avec une bibliothèque vide.
      if (e.code !== 'ENOENT') throw new HttpError(500, 'Fichier de données illisible : ' + file);
      current = { version: 0, state: null };
    }
    return current;
  }

  /** Enregistre si baseVersion est la version actuelle ; sinon renvoie { conflict: true, ... }. */
  function write(state, baseVersion) {
    const job = queue.then(async () => {
      const cur = await read();
      if (baseVersion !== cur.version) return { conflict: true, version: cur.version, state: cur.state };
      const next = { version: cur.version + 1, savedAt: new Date().toISOString(), state };
      await mkdir(dataDir, { recursive: true });
      if (cur.state) await copyFile(file, prev).catch(() => {});
      const tmp = file + '.tmp';
      await writeFile(tmp, JSON.stringify(next));
      await rename(tmp, file);
      current = { version: next.version, state };
      return { conflict: false, version: next.version };
    });
    queue = job.catch(() => {});
    return job;
  }

  return { read, write, file };
}

/** Gestionnaire HTTP : API + fichiers statiques. */
export function createHandler({ dist, dataDir, maxBytes = 25 * 1024 * 1024 }) {
  const root = resolve(dist);
  const store = createStore(dataDir);

  async function api(req, res, path) {
    if (path === '/api/health') return sendJson(res, 200, { ok: true });
    if (path !== '/api/state') throw new HttpError(404, 'Introuvable');
    if (req.method === 'GET') {
      const { version, state } = await store.read();
      return sendJson(res, 200, { version, state });
    }
    if (req.method === 'PUT') {
      let body;
      try {
        body = JSON.parse(await readBody(req, maxBytes));
      } catch (e) {
        if (e instanceof HttpError) throw e;
        throw new HttpError(400, 'JSON invalide');
      }
      if (!body || !Number.isInteger(body.baseVersion) || !isState(body.state)) throw new HttpError(400, 'Requête invalide : { baseVersion, state } attendus');
      const r = await store.write(body.state, body.baseVersion);
      return r.conflict ? sendJson(res, 409, { version: r.version, state: r.state }) : sendJson(res, 200, { version: r.version });
    }
    res.setHeader('Allow', 'GET, PUT');
    throw new HttpError(405, 'Méthode non autorisée');
  }

  async function staticFile(req, res, path) {
    if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, 'Méthode non autorisée');
    let file = resolve(root, '.' + path);
    if (file !== root && !file.startsWith(root + sep)) throw new HttpError(404, 'Introuvable');
    let st = await stat(file).catch(() => null);
    if (st && st.isDirectory()) { file = join(file, 'index.html'); st = await stat(file).catch(() => null); }
    if (!st) {
      // Application à page unique : une adresse sans extension renvoie la page principale.
      if (extname(path)) throw new HttpError(404, 'Introuvable');
      file = join(root, 'index.html');
    }
    const body = await readFile(file);
    const rel = '/' + file.slice(root.length + 1).split(sep).join('/');
    const headers = { 'Content-Type': TYPES[extname(file)] || 'application/octet-stream', 'Content-Length': body.length };
    if (NO_CACHE.has(rel)) headers['Cache-Control'] = 'no-cache';
    res.writeHead(200, headers);
    res.end(req.method === 'HEAD' ? undefined : body);
  }

  return async (req, res) => {
    try {
      const path = decodeURIComponent(new URL(req.url, 'http://x').pathname);
      if (path === '/api' || path.startsWith('/api/')) await api(req, res, path);
      else await staticFile(req, res, path);
    } catch (e) {
      const status = e instanceof HttpError ? e.status : e instanceof URIError ? 400 : 500;
      if (status === 500) console.error(e);
      if (!res.headersSent) sendJson(res, status, { error: e.message || 'Erreur' });
      else res.end();
    }
  };
}

// Lancement direct : node server/server.mjs
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const here = dirname(fileURLToPath(import.meta.url));
  const port = +(process.env.PORT || 8080);
  const host = process.env.HOST || '0.0.0.0';
  const dist = process.env.DIST_DIR || join(here, '..', 'dist');
  const dataDir = process.env.DATA_DIR || join(here, '..', 'data');
  const handler = createHandler({ dist, dataDir });
  const shown = host === '0.0.0.0' ? 'localhost' : host;
  const servers = [createServer(handler)];
  servers[0].listen(port, host, () => console.log(`Biblio : http://${shown}:${port} — données dans ${dataDir}`));
  const { TLS_CERT: cert, TLS_KEY: key } = process.env;
  if (cert && key) {
    const tls = () => ({ cert: readFileSync(cert), key: readFileSync(key) });
    const hport = +(process.env.HTTPS_PORT || 8443);
    const secure = createHttpsServer(tls(), handler);
    secure.listen(hport, host, () => console.log(`Biblio : https://${shown}:${hport} (certificat ${cert})`));
    setInterval(() => {
      try { secure.setSecureContext(tls()); } catch (e) { console.error('Certificat illisible, ancien conservé :', e.message); }
    }, 12 * 3600 * 1000).unref();
    servers.push(secure);
  }
  const stop = () => Promise.all(servers.map((s) => new Promise((ok) => s.close(ok)))).then(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}
