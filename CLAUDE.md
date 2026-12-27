# Repères pour travailler sur ce dépôt

- Lire le README avant de coder.
- Avant de pousser : `pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm test:e2e`.
- Rien de ce qui vient des notes ne doit être écrit en clair (IndexedDB, localStorage, réseau, journaux), sauf dans un coffre créé « sans chiffrement » (`NO_ENCRYPTION`). Toujours passer par `seal` et `open`.
- Le format du coffre (`src/sync/vaultFile.ts`) est lu par d'autres appareils : tout changement incompatible demande un nouveau numéro de version et la lecture de l'ancien.
- La fusion (`src/model/merge.ts`) doit rester déterministe.
- Textes de l'interface en français, tutoiement.
