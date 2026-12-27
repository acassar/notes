# Notes

Des notes chiffrées de bout en bout, dans une app installable qui marche hors ligne. Chacun choisit
où ranger la copie chiffrée : un fichier sur un disque du réseau, ou un serveur.

## Démarrer

Prérequis : Node 22 (voir `.nvmrc`) et pnpm 10 (`corepack enable`).

```bash
pnpm install
pnpm dev        # http://localhost:5173
```

| Commande         | Rôle                                                                    |
| ---------------- | ----------------------------------------------------------------------- |
| `pnpm server`    | Le serveur de synchro (données et jeton dans `data/`)                   |
| `pnpm build`     | Build de production dans `dist/`, avec le service worker                |
| `pnpm lint`      | oxlint et ESLint                                                        |
| `pnpm typecheck` | TypeScript strict                                                       |
| `pnpm test`      | Tests unitaires : chiffrement, fusion, moteur de synchro, Markdown      |
| `pnpm test:e2e`  | L'app dans un vrai navigateur (`pnpm exec playwright install chromium`) |

## Mettre en ligne

Une commande installe l'app et son serveur de synchro sur une machine qui a Docker et un domaine :
voir [docs/installer-serveur.md](docs/installer-serveur.md). Les images sont publiées à chaque
changement de `main` (elles doivent rester publiques dans les réglages des paquets GitHub). Pour construire depuis les sources :

```bash
cd deploy
cp .env.example .env    # y mettre le domaine
docker compose -f docker-compose.yml -f docker-compose.build.yml up -d --build
```

**HTTPS est obligatoire** : sans lui, le navigateur ne donne ni chiffrement, ni installation, ni accès
aux fichiers.

## La synchro par fichier

Dans Réglages, « Créer le fichier » sur le premier appareil, puis « J'ai déjà un coffre » à l'accueil
des suivants, en choisissant le même fichier. L'app relit le fichier à l'ouverture, au retour au
premier plan et chaque minute, et y écrit quelques secondes après une modification.

Un navigateur ne parle pas aux partages réseau (SMB, NFS). C'est le système qui les présente comme
des fichiers, d'où ces différences :

| Appareil                           | Synchro automatique | Comment                                                                                                                                                        |
| ---------------------------------- | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Ordinateur, Chrome ou Edge         | oui                 | Monter le partage (lecteur réseau, Finder…), le choisir                                                                                                        |
| Android, Chrome 132 ou plus récent | oui, à essayer      | Une app qui présente le partage au sélecteur de fichiers, comme [CIFS Documents Provider](https://f-droid.org/packages/com.wa2c.android.cifsdocumentsprovider) |
| Firefox, Safari, iPhone et iPad    | non                 | Sauvegardes à la main, ou un serveur                                                                                                                           |

Sur Android, l'écriture d'un fichier n'est pas atomique : une coupure peut le laisser à moitié écrit.
L'app s'en aperçoit et propose de le réécrire depuis un appareil, chacun ayant une copie complète.

Installer l'app évite que le navigateur redemande l'accès au fichier à chaque lancement.

## Comment ça marche

```
src/
  crypto/    phrase secrète, clé maîtresse, clé de secours
  model/     notes, carnets, images, et leur fusion
  storage/   IndexedDB, où tout est chiffré
  sync/      moteur, format du coffre, et un « provider » par moyen de synchro
  stores/    état de l'app (Pinia) : coffre ouvert, synchro, préférences
  editor/    TipTap, images, import et export Markdown
server/      serveur de synchro, sans dépendance, lancé tel quel par Node
```

- **Chiffrement.** Une clé maîtresse aléatoire chiffre tout en AES-256-GCM. La phrase secrète (via
  Argon2id, 64 Mio) et la clé de secours chiffrent chacune cette clé maîtresse. Changer de phrase ne
  change pas la clé maîtresse : une ancienne copie du coffre s'ouvre encore avec l'ancienne phrase.
- **Ce qui reste visible.** Dans le fichier : l'identifiant du coffre, les réglages d'Argon2id, la
  taille. Sur l'appareil, en plus : le nombre d'éléments et leurs tailles.
- **Fusion.** Chaque élément compte ses modifications par appareil. Si deux appareils ont changé la
  même note sans se voir, la plus récente garde sa place et l'autre devient une « copie en conflit ».
- **Ajouter un moyen de synchro.** Implémenter `SyncProvider` (`read` et `write`). Pour écrire un
  autre serveur, voir [docs/protocole-serveur.md](docs/protocole-serveur.md).
- **Tout voyage à chaque synchro.** C'est simple et solide pour du texte. Les images sont réduites à
  1600 px, mais des centaines de photos rendront la synchro lente.
