# Protocole du serveur de synchro

Le serveur range un seul bloc d'octets par coffre, sans l'interpréter. Il est
chiffré, sauf si la personne a choisi de ne pas chiffrer ses notes : le serveur ne peut pas le savoir. La fusion des
notes se fait dans l'app. Il a donc une seule responsabilité : ne jamais remplacer une version que
l'appareil n'a pas vue.

L'adresse complète est libre (par exemple `https://notes.exemple.fr/api/coffre`) : c'est celle qu'on
saisit dans l'app. Le serveur fourni est dans [`server/`](../server), mais tout serveur qui respecte ce
qui suit convient.

## Requêtes

Toutes portent `Authorization: Bearer <jeton>`. Un jeton inconnu reçoit `401`. Le jeton
désigne le coffre : une même adresse peut en servir plusieurs, un par jeton.

### `GET`, lire le coffre

| Cas                                  | Réponse                          |
| ------------------------------------ | -------------------------------- |
| Pas encore de coffre                 | `404`                            |
| `If-None-Match` égal à l'ETag actuel | `304`                            |
| Sinon                                | `200`, l'en-tête `ETag`, le bloc |

### `PUT`, remplacer le coffre

Le corps est le bloc (`application/octet-stream`). L'app envoie toujours une condition :

| Condition          | Accepter si                           |
| ------------------ | ------------------------------------- |
| `If-None-Match: *` | aucun coffre n'existe                 |
| `If-Match: <ETag>` | l'ETag actuel est exactement celui-là |

- Accepté : `200` ou `204`, avec le nouvel `ETag`.
- Refusé : `412`, sans rien écrire. L'app relit, fusionne et recommence.
- Trop gros : `413`. Plus de place sur le disque : `507`.
- Trop d'échanges en cours : `503`, l'app réessaie.
- Sans condition : le serveur fourni répond `428`, sans rien écrire.

La vérification et l'écriture doivent être **atomiques** (transaction, ou verrou) : c'est ce qui
empêche deux appareils de s'écraser. L'ETag doit être fort, par exemple le SHA-256 du bloc entre
guillemets. Attention aux proxys qui compressent : ils peuvent l'affaiblir en `W/"…"`.

### `POST`, créer un coffre partagé

Facultatif : sans lui, tout marche sauf la création de partages. Le jeton est celui d'un coffre ordinaire,
le corps est vide.

- Accepté : `201`, avec dans le corps le jeton d'un nouveau coffre vide, à la même adresse.
- Refusé : `409` si ce coffre en a déjà créé trop (dix sur le serveur fourni), ou est lui-même partagé.
- Pas géré : `405`.

Le serveur n'apprend ni le nom du partage, ni ses membres.

### `<adresse>/invitations`

Fait passer les accès d'un partage à une nouvelle personne, sans que le serveur puisse les lire.

| Requête                                  | Réponse                                          |
| ---------------------------------------- | ------------------------------------------------ |
| `POST`, jeton du coffre partagé, un bloc | `201`, avec dans le corps un code à usage unique |
| `DELETE`, le code à la place du jeton    | `200` et le bloc, aussitôt oublié ; sinon `404`  |

`403` si le coffre n'est pas partagé, `413` au-delà de 4 Ko. Le code expire au bout de 24 heures. Prendre
le bloc et l'oublier doit être **atomique**. Il est chiffré par l'app avec une clé qui n'est que dans le lien
d'invitation, après le « # ».

## CORS

Nécessaire si le serveur n'est pas à la même origine que l'app, y compris sur les réponses d'erreur :

```
Access-Control-Allow-Origin: https://<adresse de l'app>
Access-Control-Allow-Methods: GET, PUT, POST, DELETE
Access-Control-Allow-Headers: Authorization, Content-Type, If-Match, If-None-Match
Access-Control-Expose-Headers: ETag
```

La requête préliminaire `OPTIONS` arrive sans jeton et doit répondre `204`. Le serveur doit être en
HTTPS : le navigateur bloque une adresse `http://` appelée depuis une page en HTTPS.

## Lien de connexion

`<adresse complète>#<jeton>`. Collé dans le champ de l'adresse, il remplit aussi le jeton. C'est ce
qu'affiche `server/lien.ts`.

## Conseils

- Garder les dernières versions du bloc : c'est une sauvegarde gratuite. Mais si la personne chiffre
  ses notes après coup, les versions d'avant restent lisibles : prévoir un moyen de les effacer. Avec
  le serveur fourni, voir [« Effacer l'historique »](installer-serveur.md#effacer-lhistorique).
- Prévoir au moins 50 Mo par requête (250 sur le serveur fourni), les images voyagent dans le coffre.
- Si le coffre devient trop gros pour être renvoyé en entier, la suite logique est un bloc par note.
  Il suffira d'un autre `SyncProvider` (`src/sync/provider.ts`).
