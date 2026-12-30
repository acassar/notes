# Installer ton serveur

Ton serveur garde une copie de ton coffre et la partage entre tes appareils. Il la range telle que
l'app la lui envoie, sans l'ouvrir : si ton coffre est chiffré, personne ne peut le lire sur le
serveur. L'installation met aussi en place l'app elle-même, à la même adresse.

Tu as Home Assistant ? Le serveur s'y installe [comme un add-on](../homeassistant/notes/DOCS.md), sans
domaine ni port à ouvrir. La suite concerne une machine avec Docker.

## Ce qu'il te faut

- Une machine allumée en permanence (petit serveur loué, Raspberry Pi, NAS) avec
  [Docker](https://docs.docker.com/engine/install/).
- Un nom de domaine qui mène à cette machine, avec les ports 80 et 443 ouverts. Le certificat HTTPS
  est ensuite obtenu tout seul. Les navigateurs refusent un serveur sans HTTPS.

## Installer

```bash
curl -fsSL https://raw.githubusercontent.com/acassar/notes/main/deploy/install.sh | sh
```

Le script demande ton domaine, démarre le serveur et affiche ton **lien de connexion**. Tout est
rangé dans `~/notes-serveur`.

## Connecter l'app

À l'accueil, choisis « Sur un serveur » (ou, dans Réglages, « Brancher un serveur ») et colle le lien dans « Adresse du coffre sur le serveur » :
le jeton se remplit tout seul. Fais de même, avec le même lien, sur les appareils suivants.

Ce lien donne accès au coffre : qui l'a peut le télécharger ou l'écraser. Si le coffre est chiffré,
il faut encore ta phrase secrète ou ta clé de secours pour lire les notes.

## Ouvrir un coffre à quelqu'un

Ton serveur peut garder les coffres de plusieurs personnes. Toi seul peux en ajouter :

```bash
docker compose exec sync node server/coffres.ts ajouter Camille
```

La commande affiche un lien de connexion à lui envoyer par un moyen sûr. Il n'est montré qu'une fois.
Elle le colle dans son app, « Sur un serveur », puis choisit sa propre phrase secrète.

- Chaque coffre est séparé. Ne donne pas ton propre lien : il ouvre ton coffre.
- Si ses notes sont chiffrées, tu ne peux pas les lire. Tu vois seulement leur taille. Si elle a choisi
  de ne pas les chiffrer, tu peux les lire.
- Une fois connectée, elle retrouve son lien dans ses réglages, pour ses autres appareils.
- Les limites de place valent pour chaque coffre, voir ci-dessous.

Pour voir les coffres ouverts, avec leur dossier :

```bash
docker compose exec sync node server/coffres.ts liste
```

Pour en retirer un, avec ses notes et son historique, supprime le dossier indiqué. C'est définitif, et
son lien cesse aussitôt de marcher : `docker compose exec sync rm -r /data/<dossier>`.

## Partager des notes

Rien à faire sur le serveur : dans l'app, Réglages, « Créer un partage », puis « Inviter ». Le coffre
partagé apparaît ensuite dans la liste sous le nom « Partage » ou « Partage de Camille ». Le serveur ne
connaît ni son vrai nom, ni son contenu. Chaque coffre peut en créer dix, avec pour chacun les mêmes
limites de place. Une invitation vaut 24 heures, et un redémarrage du serveur l'annule.

## Ensuite

Ces commandes se lancent depuis `~/notes-serveur`.

| Pour…                  | Commande                                                                      |
| ---------------------- | ----------------------------------------------------------------------------- |
| Revoir le lien         | `docker compose exec sync node server/lien.ts`                                |
| Changer de jeton       | `docker compose exec sync rm /data/jeton`, puis `docker compose restart sync` |
| Mettre à jour          | Relancer la commande d'installation                                           |
| Voir ce qui ne va pas  | `docker compose logs`                                                         |
| Récupérer l'historique | `docker compose cp sync:/data/historique ./historique`                        |

## Régler la place

Dans `.env`, puis `docker compose up -d` :

| Réglage             | Par défaut | Pour chaque coffre                                         |
| ------------------- | ---------- | ---------------------------------------------------------- |
| `MAX_MB`            | 250        | Sa taille : des milliers de notes et environ 800 images    |
| `MAX_HISTORIQUE_MB` | 2000       | Ses anciennes versions ; les plus vieilles partent d'abord |

Un coffre plein occupe donc au plus 2,3 Go sur le disque : prévois-les pour chaque personne, car un
disque plein bloque la synchro de tous. Tout le coffre voyage à chaque synchro : près
de 250 Mo, elle prend plusieurs minutes sur une connexion moyenne et peut être pénible sur un téléphone.
Le serveur a alors besoin d'environ 600 Mo de mémoire par envoi. Il traite quatre demandes à la fois au
plus, deux par coffre ; les autres réessaient. Au-delà de 350 Mo, l'app ne saurait
plus ouvrir le coffre : le serveur ne va pas plus haut.

## Retrouver une note perdue

L'historique contient les dix dernières versions du coffre, puis la dernière de chaque jour sur trente
jours, dans la limite de `MAX_HISTORIQUE_MB`. Importer une ancienne version dans tes notes actuelles ne ramène pas ce que tu as modifié ou
supprimé depuis : la fusion garde toujours le plus récent. Pour revenir en arrière :

1. Récupère l'historique avec la commande ci-dessus, et choisis un fichier `.coffre` d'avant l'erreur.
2. Ouvre l'app dans une fenêtre de navigation privée, « Dans un fichier chiffré », « Ouvrir un fichier
   existant », puis ce fichier.
3. Copie le texte voulu, ou exporte tout en Markdown dans Réglages.
4. Dans ton app habituelle, colle le texte ou importe les fichiers Markdown (les images ne suivent pas).

L'historique vit sur la même machine que le coffre : copie-le ailleurs de temps en temps. Sa
place se règle avec `MAX_HISTORIQUE_MB`.

## Effacer l'historique

Deux cas où les anciennes versions gardées par le serveur posent problème :

- tu as utilisé le serveur sans chiffrement, puis choisi de chiffrer : elles restent lisibles ;
- ta phrase secrète a fuité et tu l'as changée : elles s'ouvrent encore avec l'ancienne.

Une fois la synchro à jour sur tous tes appareils, efface-les :

```bash
docker compose exec sync sh -c 'rm -f /data/historique/*'
```

Pour le coffre de quelqu'un d'autre, c'est `/data/<dossier>/historique/*`, avec le dossier donné
par `liste`.

Pense aussi aux copies que tu as faites ailleurs. Changer de phrase ne change pas la clé du coffre : si
quelqu'un a déjà pu copier une ancienne version et connaît l'ancienne phrase, il peut aussi lire la
suite. Dans ce cas, crée un nouveau coffre et importes-y tes notes en Markdown.

## Cas particuliers

- **Tu t'es trompé de domaine.** Corrige `SITE_ADDRESS` dans `.env`, puis relance l'installation.
- **Tu as déjà un proxy qui gère HTTPS.** Dans `.env`, mets `SITE_ADDRESS=:80` et `HTTP_PORT=8080`
  (et `HTTPS_PORT=8443` si le 443 est pris), puis `docker compose up -d`. Dirige ton domaine vers le
  port 8080. Dans le lien, remplace `<ton domaine>` par le tien.
  Avec nginx, ajoute `client_max_body_size 350m;` (1 Mo par défaut, trop peu pour un coffre) et
  `gzip off;` pour `/api/`. Quel que soit le proxy, ne compresse pas `/api/` : la synchro échouerait.
- **Sans script.** Télécharge [`docker-compose.yml`](../deploy/docker-compose.yml), écris
  `SITE_ADDRESS=notes.exemple.fr` dans un fichier `.env` à côté, puis `docker compose up -d`.
