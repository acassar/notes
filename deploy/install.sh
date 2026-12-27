#!/bin/sh
# Installe l'app Notes et son serveur de synchro dans ~/notes-serveur.
# Relancer le script met à jour, sans toucher aux réglages ni aux notes.
set -eu

source_url=${NOTES_SOURCE:-https://raw.githubusercontent.com/acassar/notes/main/deploy}
folder=${NOTES_DIR:-$HOME/notes-serveur}

fail() {
  echo "$1" >&2
  exit 1
}

main() {
  command -v curl >/dev/null || fail "Il manque curl."
  docker compose version >/dev/null 2>&1 ||
    fail "Il manque Docker et son module Compose : https://docs.docker.com/engine/install/"
  docker info >/dev/null 2>&1 ||
    fail "Docker ne répond pas. Il est peut-être arrêté, ou réservé à l'administrateur (sudo)."

  mkdir -p "$folder"
  cd "$folder"
  curl -fsSL "$source_url/docker-compose.yml" -o docker-compose.yml.new
  mv docker-compose.yml.new docker-compose.yml

  if [ ! -f .env ]; then
    address=${SITE_ADDRESS:-}
    if [ -z "$address" ]; then
      # Le script peut arriver par un tube : la réponse se lit au clavier, pas sur l'entrée standard.
      printf 'Domaine qui mène à cette machine (par exemple notes.exemple.fr) : ' >/dev/tty
      read -r address </dev/tty
    fi
    address=${address#https://}
    address=${address%/}
    case $address in
      '' | *[!A-Za-z0-9.:-]*) fail "Cette adresse n'est pas un nom de domaine : « $address »" ;;
    esac
    echo "SITE_ADDRESS=$address" >.env
  fi

  # Les réglages viennent de .env, pas d'une variable qui traînerait dans le terminal.
  unset SITE_ADDRESS
  [ -n "${NOTES_SKIP_PULL:-}" ] || docker compose pull
  docker compose up -d --wait

  echo
  echo "C'est installé dans $folder."
  echo "Lien de connexion, à coller dans l'app (garde-le pour toi, il donne accès à ton coffre) :"
  echo
  docker compose exec -T sync node server/lien.ts
}

# Tout est dans une fonction : un téléchargement coupé en route n'exécute rien à moitié.
main
