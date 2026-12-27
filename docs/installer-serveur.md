# Installer ton serveur

Ton serveur garde une copie de ton coffre et la partage entre tes appareils. Il la range telle que
l'app la lui envoie, sans l'ouvrir : si ton coffre est chiffré, personne ne peut le lire sur le
serveur. L'installation met aussi en place l'app elle-même, à la même adresse.

## Ce qu'il te faut

- Une machine allumée en permanence (petit serveur loué, Raspberry Pi, NAS) avec
  [Docker](https://docs.docker.com/engine/install/).
- Un nom de domaine qui mène à cette machine, avec les ports 80 et 443 ouverts. Le certificat HTTPS
  est ensuite obtenu tout seul. Les navigateurs refusent un serveur sans HTTPS.

## Installer

```bash
curl -fsSL https://raw.githubusercontent.com/acassar/notes/main/deploy/install.sh | sh
```

Le script demande ton domaine, puis si tu veux ouvrir ton serveur aux autres (voir plus bas), démarre le serveur et affiche ton **lien de connexion**. Tout est
rangé dans `~/notes-serveur`.

## Connecter l'app

À l'accueil, choisis « Sur un serveur » (ou, dans Réglages, « Brancher un serveur ») et colle le lien dans « Adresse du coffre sur le serveur » :
le jeton se remplit tout seul. Fais de même, avec le même lien, sur les appareils suivants.

Ce lien donne accès au coffre : qui l'a peut le télécharger ou l'écraser. Si le coffre est chiffré,
il faut encore ta phrase secrète ou ta clé de secours pour lire les notes.

## Ouvrir ton serveur aux autres

L'app demande toujours, à sa propre adresse, s'il y a un serveur. Avec `INSCRIPTIONS=oui` dans `.env`,
elle le propose d'office : toute personne qui ouvre ton app peut y créer son coffre, sans que tu lui
donnes rien. Elle peut toujours choisir son propre serveur à la place. Par défaut, c'est `non` : l'app
signale le serveur et demande un lien.

- Chaque personne a son coffre et son lien de connexion, à noter : tu ne peux pas le lui redonner.
- L'app n'y met que des notes chiffrées. Tu vois la taille des coffres, pas leur contenu.
- Ton coffre à toi, celui du lien affiché à l'installation, reste à part et ne change pas.
- Limites, à régler dans `.env` : 25 Mo par coffre (`MAX_MB_INSCRIT`) et 5 Go pour tous, historiques
  compris (`MAX_GO_INSCRITS`). À 80 %, le serveur ne prend plus de nouveaux coffres. Quand la place manque, les historiques sont raccourcis pour que les coffres existants continuent. Une même adresse
  peut en créer dix par jour. L'historique garde trois versions, puis une par jour sur sept jours.
- Revenir à `INSCRIPTIONS=non` arrête les créations. Les coffres déjà là continuent de marcher.

Après un changement dans `.env` : `docker compose up -d`. Les coffres sont dans `/data/coffres`, un
dossier par personne.

## Ensuite

Ces commandes se lancent depuis `~/notes-serveur`.

| Pour…                  | Commande                                                                      |
| ---------------------- | ----------------------------------------------------------------------------- |
| Revoir le lien         | `docker compose exec sync node server/lien.ts`                                |
| Changer de jeton       | `docker compose exec sync rm /data/jeton`, puis `docker compose restart sync` |
| Mettre à jour          | Relancer la commande d'installation                                           |
| Voir ce qui ne va pas  | `docker compose logs`                                                         |
| Récupérer l'historique | `docker compose cp sync:/data/historique ./historique`                        |

## Retrouver une note perdue

L'historique contient les dix dernières versions du coffre, puis la dernière de chaque jour sur trente
jours. Importer une ancienne version dans tes notes actuelles ne ramène pas ce que tu as modifié ou
supprimé depuis : la fusion garde toujours le plus récent. Pour revenir en arrière :

1. Récupère l'historique avec la commande ci-dessus, et choisis un fichier `.coffre` d'avant l'erreur.
2. Ouvre l'app dans une fenêtre de navigation privée, « Dans un fichier chiffré », « Ouvrir un fichier
   existant », puis ce fichier.
3. Copie le texte voulu, ou exporte tout en Markdown dans Réglages.
4. Dans ton app habituelle, colle le texte ou importe les fichiers Markdown (les images ne suivent pas).

L'historique vit sur la même machine que le coffre : copie-le ailleurs de temps en temps. Il peut
occuper jusqu'à quarante fois la taille du coffre.

## Effacer l'historique

Deux cas où les anciennes versions gardées par le serveur posent problème :

- tu as utilisé le serveur sans chiffrement, puis choisi de chiffrer : elles restent lisibles ;
- ta phrase secrète a fuité et tu l'as changée : elles s'ouvrent encore avec l'ancienne.

Une fois la synchro à jour sur tous tes appareils, efface-les :

```bash
docker compose exec sync sh -c 'rm -f /data/historique/*'
```

Pour une personne inscrite, son dossier porte l'empreinte de son jeton, la partie de son lien après `#`.
Elle peut la calculer elle-même et ne te donner que le résultat :

```bash
printf %s 'le-jeton' | sha256sum
docker compose exec sync sh -c 'rm -f /data/coffres/<empreinte>/historique/*'
```

Pense aussi aux copies que tu as faites ailleurs. Changer de phrase ne change pas la clé du coffre : si
quelqu'un a déjà pu copier une ancienne version et connaît l'ancienne phrase, il peut aussi lire la
suite. Dans ce cas, crée un nouveau coffre et importes-y tes notes en Markdown.

## Cas particuliers

- **Tu t'es trompé de domaine.** Corrige `SITE_ADDRESS` dans `.env`, puis relance l'installation.
- **Tu as déjà un proxy qui gère HTTPS.** Dans `.env`, mets `SITE_ADDRESS=:80` et `HTTP_PORT=8080`
  (et `HTTPS_PORT=8443` si le 443 est pris), puis `docker compose up -d`. Dirige ton domaine vers le
  port 8080. Dans le lien, remplace `<ton domaine>` par le tien.
  Avec nginx, ajoute `client_max_body_size 100m;` (1 Mo par défaut, trop peu pour un coffre) et
  `gzip off;` pour `/api/`. Quel que soit le proxy, ne compresse pas `/api/` : la synchro échouerait.
  Si ton serveur est ouvert aux autres, ce proxy doit transmettre l'adresse des visiteurs (nginx :
  `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`), et `.env` contenir
  `TRUSTED_PROXIES=private_ranges` (le script l'ajoute avec `:80`). Sinon, tous les visiteurs
  partagent les mêmes limites. C'est aussi le cas des visiteurs en IPv6 si Docker n'est pas réglé
  pour l'IPv6.
- **Beaucoup d'images.** Un coffre peut faire 100 Mo. `MAX_MB=200` dans `.env` double la limite.
- **Sans script.** Télécharge [`docker-compose.yml`](../deploy/docker-compose.yml), écris
  `SITE_ADDRESS=notes.exemple.fr` dans un fichier `.env` à côté, puis `docker compose up -d`.
