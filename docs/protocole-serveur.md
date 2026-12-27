# Protocole du serveur de synchro

Le serveur range un seul bloc d'octets par coffre, sans l'interpréter. Il est
chiffré, sauf si la personne a choisi de ne pas chiffrer ses notes : le serveur ne peut pas le savoir. La fusion des
notes se fait dans l'app. Il a donc une seule responsabilité : ne jamais remplacer une version que
l'appareil n'a pas vue.

L'adresse complète est libre (par exemple `https://notes.exemple.fr/api/coffre`) : c'est celle qu'on
saisit dans l'app. Le serveur fourni est dans [`server/`](../server), mais tout serveur qui respecte ce
qui suit convient.

## Requêtes

Toutes portent `Authorization: Bearer <jeton>`. Un jeton inconnu reçoit `401`.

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
- Trop gros : `413`.
- Sans condition : le serveur fourni répond `428`, sans rien écrire.

La vérification et l'écriture doivent être **atomiques** (transaction, ou verrou) : c'est ce qui
empêche deux appareils de s'écraser. L'ETag doit être fort, par exemple le SHA-256 du bloc entre
guillemets. Attention aux proxys qui compressent : ils peuvent l'affaiblir en `W/"…"`.

## CORS

Nécessaire si le serveur n'est pas à la même origine que l'app, y compris sur les réponses d'erreur :

```
Access-Control-Allow-Origin: https://<adresse de l'app>
Access-Control-Allow-Methods: GET, PUT
Access-Control-Allow-Headers: Authorization, Content-Type, If-Match, If-None-Match
Access-Control-Expose-Headers: ETag
```

La requête préliminaire `OPTIONS` arrive sans jeton et doit répondre `204`. Le serveur doit être en
HTTPS : le navigateur bloque une adresse `http://` appelée depuis une page en HTTPS.

## Lien de connexion

`<adresse complète>#<jeton>`. Collé dans le champ de l'adresse, il remplit aussi le jeton. C'est ce
qu'affiche `server/lien.ts`.

## Serveur proposé par l'app

L'app demande `GET /api/serveur`, sans jeton, à l'adresse où elle est servie. Réponse attendue :

```json
{ "service": "notes-sync", "inscriptions": true, "complet": false }
```

- `inscriptions` vrai : l'app propose d'y créer un coffre à `/api/coffres`. Elle tire au hasard un jeton
  de 64 chiffres hexadécimaux, qui désigne le coffre et y donne accès. Le premier `PUT` le crée ; le
  reste du protocole ne change pas. L'app n'y envoie jamais de notes sans chiffrement.
- `inscriptions` faux : l'app remplit l'adresse `/api/coffre`, et la personne donne son jeton.

- `complet` vrai : plus de place pour un nouveau coffre, l'app ne le propose pas.

Réponses en plus à `/api/coffres` : `429` (trop de demandes, l'app réessaie) et `507` (plus de place).

## Conseils

- Garder les dernières versions du bloc : c'est une sauvegarde gratuite. Mais si la personne chiffre
  ses notes après coup, les versions d'avant restent lisibles : prévoir un moyen de les effacer. Avec
  le serveur fourni, voir [« Effacer l'historique »](installer-serveur.md#effacer-lhistorique).
- Prévoir au moins 50 Mo par requête, les images voyagent dans le coffre.
- Si le coffre devient trop gros pour être renvoyé en entier, la suite logique est un bloc par note.
  Il suffira d'un autre `SyncProvider` (`src/sync/provider.ts`).
