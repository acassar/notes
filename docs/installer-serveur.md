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

Le script demande ton domaine, démarre le serveur et affiche ton **lien de connexion**. Tout est
rangé dans `~/notes-serveur`.

## Connecter l'app

Choisis le serveur comme moyen de synchro et colle le lien dans « Adresse du coffre sur le serveur » :
le jeton se remplit tout seul. Sur les appareils suivants, « J'ai déjà un coffre », puis le même lien.

Ce lien donne accès au coffre : qui l'a peut le télécharger ou l'écraser. Si le coffre est chiffré,
il faut encore ta phrase secrète ou ta clé de secours pour lire les notes. Un serveur garde un seul coffre.

## Ensuite

Ces commandes se lancent depuis `~/notes-serveur`.

| Pour…                  | Commande                                                                      |
| ---------------------- | ----------------------------------------------------------------------------- |
| Revoir le lien         | `docker compose exec sync node server/lien.ts`                                |
| Changer de jeton       | `docker compose exec sync rm /data/jeton`, puis `docker compose restart sync` |
| Mettre à jour          | Relancer la commande d'installation                                           |
| Voir ce qui ne va pas  | `docker compose logs`                                                         |
| Récupérer l'historique | `docker compose cp sync:/data/historique ./historique`                        |

L'historique contient les dix dernières versions du coffre, puis la dernière de chaque jour sur trente
jours. Chaque fichier `.coffre` s'importe dans Réglages, « Importer un coffre ». Il vit sur la même
machine que le coffre : copie-le ailleurs de temps en temps.

## Cas particuliers

- **Tu as déjà un proxy qui gère HTTPS.** Dans `.env`, mets `SITE_ADDRESS=:80` et `HTTP_PORT=8080`
  (et `HTTPS_PORT=8443` si le 443 est pris), puis `docker compose up -d`. Dirige ton domaine vers le
  port 8080. Dans le lien, remplace `<ton domaine>` par le tien.
- **Beaucoup d'images.** Un coffre peut faire 100 Mo. `MAX_MB=200` dans `.env` double la limite.
- **Sans script.** Télécharge [`docker-compose.yml`](../deploy/docker-compose.yml), écris
  `SITE_ADDRESS=notes.exemple.fr` dans un fichier `.env` à côté, puis `docker compose up -d`.
