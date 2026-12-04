# 📚 Biblio — gestion de catalogue (PWA)

Application web progressive pour gérer une bibliothèque : catalogue, scan du code-barres ISBN (caméra ou photo),
remplissage automatique via Google Books / Open Library, catégories, auteurs, éditeurs, statistiques, thème clair/sombre,
import/export CSV et JSON.

- **Tableau de bord personnalisable** : les blocs (compteurs, graphiques, derniers ajouts avec couvertures) se réorganisent par glisser-déposer (souris, tactile) ou au clavier (poignée ⠿ + flèches) ; la disposition est enregistrée et incluse dans la sauvegarde JSON.
- **Comptes et rôles** : connexion par nom d’utilisateur et mot de passe, avec trois rôles (Administrateur, Gestionnaire, Lecteur) — voir « Accès et rôles » plus bas.
- **Hors ligne** : installable (ordinateur, Android, iPhone/iPad) et utilisable sans connexion.
- **Données locales ou partagées** : sans serveur, tout est enregistré dans le navigateur de l’appareil (`localStorage`) ; avec l’image Docker, la bibliothèque est enregistrée sur le serveur et partagée entre appareils (voir « Lancer avec Docker »).
- **Aucune dépendance** : seulement Node.js ≥ 20 pour construire le site.

## Structure du monorepo

```
.
├── apps/
│   └── web/                 Application PWA (interface, service worker, manifeste, icônes)
│       ├── public/          index.html, manifest.webmanifest, sw.js (modèle), icons/
│       └── src/             main.js (interface), scanner.js (code-barres), pwa.js (installation/mises à jour), styles.css
├── packages/
│   └── core/                Logique métier sans interface, testée (ISBN, stockage, CSV, sauvegarde JSON, recherche ISBN)
├── scripts/
│   ├── build.mjs            Assemble apps/web + packages/core dans dist/ et génère le service worker
│   └── serve.mjs            Serveur local pour prévisualiser dist/
└── .github/workflows/       Tests + déploiement automatique sur GitHub Pages
```

## Accès et rôles

Au premier lancement, l’application demande de créer le compte **Administrateur**. Celui-ci ajoute ensuite les autres utilisateurs dans le menu *Utilisateurs*.

| Action | Administrateur | Gestionnaire | Lecteur |
|---|:-:|:-:|:-:|
| Consulter tableau de bord, catalogue, fiches, statistiques | ✅ | ✅ | ✅ |
| Ajouter / modifier / supprimer des livres, scanner | ✅ | ✅ | — |
| Gérer catégories, auteurs, éditeurs | ✅ | ✅ | — |
| Importer / exporter le CSV | ✅ | ✅ | — |
| Nom de la bibliothèque, clé API | ✅ | — | — |
| Sauvegarde / restauration JSON, réinitialisation | ✅ | — | — |
| Gérer les utilisateurs et leurs rôles | ✅ | — | — |

Chacun peut changer son mot de passe (Paramètres → Mon compte). Un administrateur peut réinitialiser le mot de passe de n’importe quel utilisateur ; il reste toujours au moins un administrateur. Les mots de passe sont salés et hachés (PBKDF2-SHA256), jamais stockés en clair. Les comptes ne sont **pas** inclus dans la sauvegarde JSON, et un import ou une réinitialisation les conserve.

**Limite importante.** L’authentification se fait dans le navigateur : comptes et livres sont dans le `localStorage` (et, avec le serveur Docker, dans `biblio.json`, lisible par l’API sans mot de passe). Les rôles encadrent l’usage normal de l’interface, mais ne constituent pas une barrière de sécurité : quelqu’un qui maîtrise les outils de développement du navigateur sur cet appareil peut lire ou modifier les données. Pour un contrôle d’accès réellement étanche, il faudrait un serveur d’authentification et une base de données centrale.

**Mot de passe administrateur perdu** (et aucun autre administrateur) : sur l’appareil, ouvrez la console du navigateur (F12) et exécutez
`const s=JSON.parse(localStorage.getItem('biblio_v1'));s.users=[];localStorage.setItem('biblio_v1',JSON.stringify(s));location.reload()`
— les livres sont conservés, et l’écran de création du compte administrateur réapparaît. Pensez donc à créer deux administrateurs.

## Commandes

```bash
npm test          # tests du package core (node:test)
npm run build     # construit dist/
npm run dev       # construit puis sert http://127.0.0.1:8080
npm run check     # tests + build
```

`localhost` est un contexte sécurisé : service worker, installation et caméra fonctionnent sans HTTPS sur votre machine.
Pour tester sur un téléphone, déployez sur GitHub Pages (HTTPS) : la caméra et l’installation l’exigent.

## Lancer avec Docker (bibliothèque partagée entre appareils)

L’image Docker contient un petit serveur Node (`server/server.mjs`, sans dépendance) qui sert l’application **et enregistre
la bibliothèque sur le disque** (`/data/biblio.json`). Tous les appareils qui ouvrent la même adresse partagent alors la même
bibliothèque et les mêmes comptes ; chaque navigateur en garde une copie pour fonctionner hors connexion.

```bash
docker compose up -d --build
```

Ouvrez ensuite **http://localhost:8080**. Les données sont dans le dossier `data/` à côté du `docker-compose.yml`
(`biblio.json`, plus `biblio.prev.json` = l’enregistrement précédent). Sauvegarder ce dossier suffit.

- **Premier lancement** : si le serveur est vide, le premier navigateur qui s’y connecte y dépose sa bibliothèque.
  Un navigateur qui avait déjà sa propre bibliothèque propose d’en télécharger une sauvegarde JSON avant de passer à celle du serveur.
- **Deux appareils modifient en même temps** : le serveur refuse d’écraser ; l’application demande quelle version garder.
- **Hors connexion** : les modifications restent sur l’appareil et sont envoyées au retour de la connexion.
- **Sans serveur** (GitHub Pages, Netlify, `npm run dev`) : l’application fonctionne comme avant, données locales uniquement.

Sans Docker : `npm run serve` (construit puis lance le serveur ; données dans `./data`, variables `PORT`, `HOST`, `DATA_DIR`).

API : `GET /api/state` → `{ version, state }` ; `PUT /api/state` avec `{ baseVersion, state }` → `{ version }`, ou **409** si un autre
appareil a enregistré depuis `baseVersion` ; `GET /api/health`. L’API n’a pas d’authentification : réservez-la à votre réseau local.

**Caméra en direct = HTTPS.** En HTTP (`http://IP:8080`), le navigateur interdit la caméra en direct : le bouton 📷 ouvre alors
l’appareil photo et lit le code-barres sur la photo. Pour la visée en direct, donnez un certificat au serveur (même auto-signé,
il doit contenir l’adresse IP) : variables `TLS_CERT` et `TLS_KEY` (fichiers PEM), port `HTTPS_PORT` (8443 par défaut).
Exemple pour réutiliser le certificat d’openmediavault (Système → Certificats → SSL) :

```yaml
    ports: ["8080:8080", "8443:8443"]
    environment:
      TLS_CERT: /certs/cert.pem
      TLS_KEY: /certs/key.pem
    volumes:
      - ./data:/data
      - /etc/ssl/certs/openmediavault-<uuid>.crt:/certs/cert.pem:ro
      - /etc/ssl/private/openmediavault-<uuid>.key:/certs/key.pem:ro
```

Avec un certificat auto-signé, chaque appareil doit l’accepter (Android : « Continuer vers le site », ou l’installer dans
Sécurité → Chiffrement et identifiants pour aussi avoir l’installation et le hors connexion ; iPhone : installer le profil puis
l’activer dans Réglages → Général → Informations → Réglages des certificats).

## Déployer sur GitHub Pages

1. Créez un dépôt GitHub vide, puis poussez ce code sur la branche `main` :

   ```bash
   git remote add origin https://github.com/<votre-compte>/<votre-depot>.git
   git push -u origin main
   ```

2. Dans le dépôt : **Settings → Pages → Build and deployment → Source : GitHub Actions**.
3. Le workflow `Tests et déploiement GitHub Pages` se lance à chaque push sur `main`.
   L’application est publiée sur `https://<votre-compte>.github.io/<votre-depot>/`.

Tous les chemins sont relatifs : l’application fonctionne aussi bien à la racine d’un domaine que dans un sous-dossier.

## Utiliser l’application

- **Installer** : bouton « Installer l’application » (menu latéral ou Paramètres) ; sur iPhone/iPad : Partager → « Sur l’écran d’accueil ».
- **Hors ligne** : après le premier chargement, tout fonctionne sans réseau, sauf la recherche par ISBN.
  Le lecteur de code-barres (bibliothèque `html5-qrcode`, chargée depuis jsDelivr) est mis en cache après la première ouverture en ligne ;
  la lecture depuis une photo utilise l’API native `BarcodeDetector` quand elle existe.
- **Mises à jour** : quand une nouvelle version est déployée, un message propose « Actualiser ».
- **Sauvegarde** : les données restent sur l’appareil. Exportez régulièrement le **JSON complet** (Paramètres), surtout avant
  de vider les données du navigateur. « Protéger mes données » demande au navigateur de ne pas effacer le stockage automatiquement.
- **Clé API Google Books** (facultative, gratuite) : à saisir dans Paramètres si le quota anonyme est atteint. Elle est enregistrée
  localement et incluse dans l’export JSON : ne partagez pas ce fichier.
- Raccourci d’icône « Scanner un livre » (appui long sur l’icône sur Android) : ouvre directement le formulaire d’ajout avec la caméra.

## Notes techniques

- `@biblio/core` est résolu dans le navigateur par une *import map* (`index.html`) qui pointe vers `dist/core/`.
- `scripts/build.mjs` calcule une empreinte de tous les fichiers : le service worker change de version (et propose la mise à jour)
  uniquement quand le contenu change.
- Stratégies de cache : application pré-cachée (cache d’abord), lecteur de code-barres en *stale-while-revalidate*,
  couvertures en cache d’abord (200 maximum), API Google Books / Open Library toujours sur le réseau.
