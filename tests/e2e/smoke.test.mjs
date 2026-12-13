// Test de bout en bout de l’interface : construit dist/, le sert en local et rejoue les parcours principaux
// dans Chromium. Nécessite Playwright (non inclus dans le dépôt pour garder zéro dépendance) :
//   npm install --no-save playwright && npx playwright install chromium && npm run test:e2e
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const PORT = 8000 + Math.floor(Math.random() * 900);
const URL0 = `http://127.0.0.1:${PORT}/`;
let server, browser, page;
const errors = [];

before(async () => {
  execFileSync(process.execPath, [join(root, 'scripts', 'build.mjs')], { stdio: 'ignore' });
  server = spawn(process.execPath, [join(root, 'scripts', 'serve.mjs'), '--port', String(PORT)], { stdio: 'pipe' });
  await new Promise((ok) => server.stdout.once('data', ok));
  browser = await chromium.launch();
  const ctx = await browser.newContext({ serviceWorkers: 'block' });
  await ctx.route(/^https?:\/\/(?!127\.0\.0\.1)/, (r) => r.abort()); // aucun accès réseau externe
  page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Romans' : undefined));
  await page.goto(URL0);
});
after(async () => { await browser?.close(); server?.kill(); });

const go = (h) => page.evaluate((x) => { location.hash = x; }, h);
const noErrors = () => assert.deepEqual(errors.splice(0), []);

test('création du compte administrateur', async () => {
  await page.fill('#su_name', 'admin');
  await page.fill('#su_p1', 'motdepasse1');
  await page.fill('#su_p2', 'motdepasse1');
  await page.click('#lbtn');
  await page.waitForSelector('#dgrid');
  noErrors();
});

test('toutes les pages s’affichent', async () => {
  for (const h of ['catalogue', 'statistiques', 'parametres', 'utilisateurs', 'dashboard']) {
    await go(h);
    await page.waitForSelector('#view > *');
  }
  noErrors();
});

test('ajout, modification et suppression d’un livre', async () => {
  await go('catalogue');
  await page.click('text=+ Ajouter un livre');
  await page.evaluate(() => window.showManual()); // pas de caméra en test : saisie manuelle
  await page.fill('#f_titre', 'Livre de test');
  await page.fill('#f_auteur', 'Auteur Test');
  await page.fill('#f_isbn', '978-2-07-036822-8');
  await page.click('#vbtn');
  await page.fill('#q_cat', 'Livre de test');
  assert.equal(await page.locator('#res .card').count(), 1);

  await page.click('#res .card');
  await page.click('text=Modifier');
  await page.fill('#f_titre', 'Livre modifié');
  await page.click('#vbtn');
  await page.fill('#q_cat', 'Livre modifié');
  await page.click('#res .card');
  await page.click('text=Supprimer');
  await page.waitForFunction(() => !JSON.parse(localStorage.getItem('biblio_v1')).books.some((b) => b.titre === 'Livre modifié'));
  noErrors();
});

test('une catégorie ne peut pas prendre le nom d’une autre', async () => {
  await go('parametres');
  await page.fill('#nc', 'Poésie');
  await page.click('button[onclick="addCat()"]');
  await page.click('tr:has-text("Poésie") >> text=Renommer'); // la boîte de dialogue répond « Romans »
  assert.equal(await page.locator('td', { hasText: /^Romans$/ }).count(), 1);
  noErrors();
});

test('export puis import JSON et CSV', async () => {
  await go('parametres');
  const [j] = await Promise.all([page.waitForEvent('download'), page.click('text=Exporter JSON')]);
  await Promise.all([page.waitForEvent('dialog'), page.setInputFiles('input[accept=".json,application/json"]', await j.path())]); // « Remplacer… ? »
  const [c] = await Promise.all([page.waitForEvent('download'), page.click('text=Exporter CSV')]);
  const [msg] = await Promise.all([page.waitForEvent('dialog'), page.setInputFiles('input[accept=".csv,text/csv"]', await c.path())]);
  assert.match(msg.message(), /^0 ajouté\(s\)/); // tout est déjà dans le catalogue
  noErrors();
});

test('ajout d’un livre même sans aucune catégorie', async () => {
  await page.evaluate(() => {
    const s = JSON.parse(localStorage.getItem('biblio_v1'));
    s.cats = []; s.books = [];
    localStorage.setItem('biblio_v1', JSON.stringify(s));
  });
  await page.reload();
  await go('catalogue');
  await page.click('text=+ Ajouter un livre');
  assert.equal(await page.locator('#f_catId option').textContent(), 'Divers');
  await page.keyboard.press('Escape');
  noErrors();
});

test('un lecteur ne peut pas modifier le catalogue', async () => {
  await go('utilisateurs');
  await page.fill('#nu_name', 'lea');
  await page.fill('#nu_p1', 'motdepasse2');
  await page.fill('#nu_p2', 'motdepasse2');
  await page.click('button[onclick="addUser()"]');
  await page.click('button[title="Se déconnecter"]');
  await page.selectOption('#lu', { label: 'lea' });
  await page.fill('#lp', 'motdepasse2');
  await page.click('#lbtn');
  await page.waitForSelector('#dgrid');
  assert.equal(await page.locator('text=+ Ajouter un livre').count(), 0);
  await go('utilisateurs'); // page réservée : retour au tableau de bord
  await page.waitForSelector('#dgrid');
  noErrors();
});

test('mauvais mot de passe refusé', async () => {
  await page.click('button[title="Se déconnecter"]');
  await page.fill('#lp', 'mauvais');
  await page.click('#lbtn');
  await page.waitForFunction(() => document.getElementById('lerr').textContent);
  assert.equal(await page.textContent('#lerr'), 'Mot de passe incorrect.');
  noErrors();
});
