# Notes

Des notes dans une app installable qui marche hors ligne, et que chacun range où il veut. L'app le
demande au premier lancement, puis garde une couleur à l'écran pour rappeler où elles sont :

| Choix                   | Couleur | Où sont les notes                                              |
| ----------------------- | ------- | -------------------------------------------------------------- |
| Sur cet appareil        | violet  | Ici seulement, chiffrées                                       |
| Dans un fichier chiffré | ambre   | Ici, et dans un fichier sur un disque du réseau ou une clé     |
| Sur un serveur          | vert    | Ici, et chiffrées sur son serveur, ou celui d'un proche        |
| Sans chiffrement        | rouge   | Lisibles par qui y a accès, ici, dans un fichier ou un serveur |

On peut changer d'avis dans les réglages, chiffrement compris.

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

Sous Home Assistant, le serveur de synchro s'installe comme un add-on, joignable en HTTPS par
Tailscale : voir [homeassistant/notes/DOCS.md](homeassistant/notes/DOCS.md). Son image n'est publiée
que quand `version` augmente dans `homeassistant/notes/config.yaml` : c'est à faire pour chaque
changement du serveur à livrer aux personnes qui l'utilisent.

**HTTPS est obligatoire** : sans lui, le navigateur ne donne ni chiffrement, ni installation, ni accès
aux fichiers.

## La synchro par fichier

Dans Réglages, « Créer le fichier » sur le premier appareil, puis « Dans un fichier chiffré » à
l'accueil des suivants, en ouvrant le même fichier. L'app relit le fichier à l'ouverture, au retour au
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

## Partager des notes

Dans Réglages, « Créer un partage », puis « Inviter » : la personne ouvre le lien, ou scanne le code, et
c'est tout. Ensuite, le menu d'une note permet de la partager. Elle reste dans le coffre de chacun, parmi ses
autres notes, avec une étiquette.

- Il faut un serveur que tout le monde peut joindre, et un coffre personnel chiffré. Le coffre personnel, lui,
  peut être n'importe où.
- Seuls le titre, le texte et les images sont partagés. Chacun a ses carnets, tags, favoris et épingles.
- **Ne plus partager** retire la note du partage pour tout le monde. Chacun garde la sienne, telle qu'il l'a.
- **Supprimer** une note partagée ne la supprime que chez soi. Elle n'y revient pas.
- **Quitter** un partage laisse ses notes dans son coffre, à part. Les autres ne perdent rien.
- Tous les membres ont les mêmes droits. Personne ne peut en exclure un autre : il faut créer un nouveau
  partage sans lui. Ce qu'il a déjà reçu lui reste.
- Si plus aucun membre n'a son coffre personnel, le partage est perdu.
- On n'écrit pas à deux en direct : les changements arrivent à la synchro, chaque minute au plus.

## Comment ça marche

```
src/
  crypto/    phrase secrète, clé maîtresse, clé de secours
  model/     notes, carnets, images, et leur fusion
  storage/   IndexedDB, chiffré sauf choix contraire
  sync/      moteur, format du coffre, et un « provider » par moyen de synchro
  stores/    état de l'app (Pinia) : coffre ouvert, synchro, préférences
  editor/    TipTap, images, import et export Markdown
server/      serveur de synchro, sans dépendance, lancé tel quel par Node
```

- **Chiffrement.** Une clé maîtresse aléatoire chiffre tout en AES-256-GCM. La phrase secrète (via
  Argon2id, 64 Mio) et la clé de secours chiffrent chacune cette clé maîtresse. Changer de phrase ne
  change pas la clé maîtresse : une ancienne copie du coffre s'ouvre encore avec l'ancienne phrase.
- **Empreinte.** Au choix, sur chaque appareil. Une clé d'accès (WebAuthn) rend, après l'empreinte, le
  visage ou le code de l'écran, un secret (extension PRF) qui chiffre une copie de la clé maîtresse.
  Cette copie reste sur l'appareil et ne part jamais dans le fichier ni sur le serveur. L'option
  n'apparaît que si l'appareil sait vérifier une empreinte, et l'activation échoue proprement si le
  gestionnaire de mots de passe ne gère pas PRF. Sur Android : Chrome, ou Firefox 149 et plus, avec
  Google Password Manager. La clé d'accès est liée au domaine : en changer oblige à la réactiver.
- **Sans chiffrement.** Même code, avec la valeur `NO_ENCRYPTION` à la place de la clé. Changer
  d'avis crée un nouveau coffre, qui remplace la copie synchronisée. Les autres appareils doivent
  alors rouvrir les notes.
- **Ce qui reste visible** d'un coffre chiffré. Dans le fichier : l'identifiant du coffre et de ceux qui l'ont
  rejoint, les réglages d'Argon2id, la taille. Sur l'appareil, en plus : le nombre d'éléments, leurs tailles,
  lesquels attendent la synchro, et la date de la dernière. Sur le serveur : quel coffre a créé quel
  partage, et depuis quelles adresses un coffre partagé est lu.
- **Fusion.** Chaque élément compte ses modifications par appareil. Si deux appareils ont changé la
  même note sans se voir, la plus récente garde sa place et l'autre devient une « copie en conflit ».
- **Un autre coffre au branchement.** Si le fichier ou le serveur choisi dans les réglages contient
  déjà d'autres notes, l'app propose de réunir les deux, avec la phrase secrète du coffre trouvé. Les
  notes de l'appareil sont rechiffrées avec sa clé, puis la synchro habituelle fait la fusion.
- **Partage.** Un coffre partagé est un coffre ordinaire du serveur, sans phrase secrète. Ses accès (adresse,
  jeton, clé de secours) sont un élément du coffre personnel de chaque membre : tous ses appareils les
  retrouvent. Une note partagée a un second compteur de modifications, pour son titre et son texte
  (`src/model/merge.ts`), et `src/model/sharing.ts` la recopie d'un coffre à l'autre.
- **Invitation.** Le lien contient une clé et un code. Le code permet de prendre, une seule fois et dans les
  24 heures, les accès du partage que le serveur garde chiffrés avec cette clé. Le navigateur n'envoie jamais
  la clé.
- **Version du coffre.** Un coffre personnel qui a des partages passe au format 3, qu'une app plus ancienne
  refuse au lieu de le fusionner de travers. Il suffit de la rouvrir pour qu'elle se mette à jour.
- **Serveur éteint ou disque absent.** Tout reste enregistré ici. L'app affiche « En attente », le
  nombre de notes à envoyer et la date de la dernière synchro, même après une fermeture. Elle
  réessaie chaque minute tant qu'elle est à l'écran.
- **Ajouter un moyen de synchro.** Implémenter `SyncProvider` (`read` et `write`). Pour écrire un
  autre serveur, voir [docs/protocole-serveur.md](docs/protocole-serveur.md).
- **Tout voyage à chaque synchro.** C'est simple et solide pour du texte. Les images sont réduites à
  1600 px, mais des centaines de photos rendront la synchro lente.
