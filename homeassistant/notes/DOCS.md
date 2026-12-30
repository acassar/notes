# Serveur de synchro Notes

L'add-on garde une copie de tes notes et la partage entre tes appareils. Il ne contient que le
serveur : l'app s'ouvre à son adresse habituelle. Si ton coffre est chiffré, personne ne peut le lire
sur le serveur.

## Pourquoi Tailscale

L'app est servie en HTTPS, et le navigateur lui interdit de joindre un serveur en simple HTTP.
[Tailscale](https://tailscale.com) donne au serveur une adresse HTTPS avec un vrai certificat, que
seuls les appareils de ton réseau Tailscale peuvent joindre.

L'add-on a son propre Tailscale et apparaît comme une machine « notes ». Il ne touche pas à l'add-on
Tailscale qui sert peut-être déjà à joindre Home Assistant, et n'en a pas besoin.

## Installer

1. Dans Home Assistant, ouvre la boutique d'add-ons (« Apps » dans les versions récentes), puis le
   menu, « Dépôts », et ajoute `https://github.com/acassar/notes`.
2. Installe « Notes », démarre-le et ouvre son interface.
3. Suis la page : elle te fait relier le serveur à Tailscale puis, si ce n'est pas déjà fait, activer
   HTTPS sur ton réseau.
4. Dans Tailscale, ouvre le menu de la machine « notes » et choisis « Disable key expiry ». Sinon, le
   serveur sera déconnecté au bout de quelques mois.

Active aussi le démarrage automatique et le chien de garde dans la page de l'add-on.

## Connecter l'app

Sur un appareil connecté à Tailscale, ouvre l'app, choisis « Sur un serveur » et colle le lien de
connexion affiché par l'add-on. Fais de même sur les autres appareils, avec le même lien.

- Le navigateur demande d'autoriser l'accès aux appareils du **réseau local** : accepte, et coche
  « ne plus demander » s'il le propose. Une adresse Tailscale compte comme locale.
- La toute première connexion peut échouer pendant que le certificat se crée. Réessaie au bout d'une
  minute.
- Hors de Tailscale, l'app garde tout sur l'appareil et synchronise dès que le serveur redevient
  joignable.

## Masquer ton lien

La page de l'add-on est ouverte à tous les administrateurs de Home Assistant. Une fois un premier
appareil synchronisé et ton lien rangé en lieu sûr, clique sur « Je l'ai mis en lieu sûr, le masquer ».
Il marche toujours, mais le serveur n'en garde qu'une empreinte, qui ne permet pas de le retrouver.

- **Pour le revoir**, ouvre les réglages de l'app sur un appareil déjà branché.
- **Pour en changer**, il faut coller le lien actuel. Le nouveau s'affiche jusqu'à ce que tu le masques.
- **S'il est perdu**, prends-le sur un appareil déjà branché. S'il n'y en a pas, supprime ton coffre (voir
  « Supprimer un coffre ») : tu repars d'un coffre vide, avec un nouveau lien, et un appareil qui a encore
  tes notes les y renvoie. Le serveur ne peut pas donner un nouveau lien vers l'ancien coffre : n'importe
  quel administrateur pourrait alors s'en servir.
- **S'il a pu être vu, ou si une sauvegarde a été faite avant**, change-le, rebranche tes appareils, puis
  masque le nouveau.

Ce que ça ne protège pas : un administrateur de Home Assistant peut télécharger une sauvegarde, qui
contient les coffres, et l'effacer ou la remplacer. **Seul le chiffrement l'empêche de lire tes notes** :
s'il n'est pas activé, active-le dans l'app, puis efface les anciennes versions. Il peut aussi changer
le lien d'un coffre ouvert à quelqu'un d'autre, et donc télécharger ce coffre.

## Ouvrir un coffre à quelqu'un

1. Sur la page de l'add-on, donne un nom et ouvre un coffre. Envoie le lien affiché à la personne :
   il ne sera plus montré.
2. Donne-lui accès au serveur : dans Tailscale, menu de la machine « notes », « Share ». Elle n'aura
   accès qu'à cette machine, pas au reste de ton réseau.

## Partager des notes

Dans l'app : Réglages, « Créer un partage », puis « Inviter ». Rien à faire ici. La personne invitée doit
seulement avoir accès à la machine « notes » (étape 2 ci-dessus), même si ses propres notes sont ailleurs.

Le coffre partagé apparaît sur cette page sous le nom « Partage » ou « Partage de… ». Le serveur ne connaît
ni son vrai nom, ni son contenu. Chaque coffre peut en créer dix. Une invitation vaut 24 heures, et un
redémarrage de l'add-on l'annule.

## Supprimer un coffre

Sur la page de l'add-on, sous le nom du coffre : « Gérer », puis « Supprimer le coffre… », et confirme.

- Son lien cesse aussitôt de marcher. Les notes déjà présentes sur les appareils de la personne y
  restent, mais ne se synchronisent plus.
- Le coffre attend 30 jours dans la « Corbeille », en bas de la page. « Restaurer » lui rend ses notes,
  ses anciennes versions et son lien. Passé ce délai, il est effacé pour de bon. Seul compte le temps où
  l'add-on est en marche.
- En attendant, il occupe toujours sa place sur le disque et dans les sauvegardes de Home Assistant.
  « Effacer maintenant… » le retire sans attendre, et sans retour possible.
- Les sauvegardes de Home Assistant déjà faites le gardent. En restaurer une le ramène, dans la
  corbeille s'il y était, avec les jours qu'il lui restait alors.

Ton propre coffre, celui du premier lien de la page, se supprime de la même façon. Un coffre vide le
remplace, avec un nouveau lien à coller dans l'app de chaque appareil. S'il est restauré, l'ancien revient
parmi « Les autres coffres » et s'ouvre avec son ancien lien. S'il était masqué, ce lien n'est montré nulle
part, et il faut toujours le connaître pour en changer.

## Retrouver ou effacer d'anciennes versions

- **Retrouver.** Les versions passées de ton coffre sont dans les sauvegardes de Home Assistant.
  Télécharge une sauvegarde de l'add-on (déchiffrée, si Home Assistant te le propose) et ouvre
  l'archive : elles sont dans `notes/historique`, ou `notes/coffres/<dossier>/historique` pour les autres
  personnes. La suite est décrite dans
  [« Retrouver une note perdue »](https://github.com/acassar/notes/blob/main/docs/installer-serveur.md#retrouver-une-note-perdue).
- **Effacer.** Sur la page de l'add-on, « Gérer », puis « Effacer les anciennes versions ». C'est à faire
  si tu as chiffré des notes qui ne l'étaient pas, ou si quelqu'un a connu ton ancienne phrase. Attends
  d'abord que la synchro soit à jour sur tous tes appareils, sinon la version à effacer reviendra.
  Supprime aussi les sauvegardes de Home Assistant qui les contiennent. Si quelqu'un a pu copier une
  ancienne version **et** connaît l'ancienne phrase, ça ne suffit pas : la clé du coffre n'a pas changé.
  Crée alors un nouveau coffre et importes-y tes notes en Markdown.

Un lien perdu, ou connu de quelqu'un, se change au même endroit. Pour le tien, une fois masqué, il faut
encore le connaître.

## Adresse, sauvegardes et mises à jour

- Les coffres, leurs anciennes versions et l'identité Tailscale entrent dans les sauvegardes de Home
  Assistant. Restaurer une sauvegarde redonne la même adresse et les mêmes liens.
  Si elle date d'avant que tu changes ou masques le tien, l'ancien lien marche et s'affiche de nouveau :
  change-le, puis masque-le.
- **Désinstaller l'add-on efface les coffres du serveur.** Si tu réinstalles sans restaurer, supprime
  d'abord l'ancienne machine « notes » dans Tailscale : sinon la nouvelle s'appellera « notes-1 » et
  l'adresse changera.
- Renommer la machine ou le réseau Tailscale change aussi l'adresse. Il faut alors rebrancher l'app.

## Si ça ne marche pas

| Ce que tu vois                  | À vérifier                                                                                                               |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| « Serveur injoignable »         | Tailscale est actif sur l'appareil, et l'accès au réseau local est autorisé dans les réglages du navigateur pour ce site |
| « Le serveur refuse le jeton »  | Le lien a été collé en entier                                                                                            |
| La page reste sur « Démarrage » | Le journal de l'add-on                                                                                                   |
