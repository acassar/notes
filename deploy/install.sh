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

  address=${SITE_ADDRESS:-}
  if [ -z "$address" ] && grep -qs '^SITE_ADDRESS=.' .env; then
    echo "Réglages gardés : $(grep '^SITE_ADDRESS=' .env) (à changer dans $folder/.env)"
  else
    if [ -z "$address" ]; then
      # Le script peut arriver par un tube : la réponse se lit au clavier, pas sur l'entrée standard.
      printf 'Domaine qui mène à cette machine (par exemple notes.exemple.fr) : ' >/dev/tty
      read -r address </dev/tty
    fi
    address=${address#https://}
    address=${address%/}
    case $address in
      :80) ;; # derrière un proxy qui gère déjà HTTPS
      *:*) fail "Donne le domaine sans port. Le port se règle avec HTTPS_PORT dans $folder/.env." ;;
      '' | *[!A-Za-z0-9.-]*) fail "Ce n'est pas un nom de domaine : « $address »" ;;
      localhost) ;; # pour essayer sur cette machine
      *[!0-9.]*.*) ;;
      *) fail "Il faut un vrai domaine (notes.exemple.fr) : HTTPS ne marche ni avec une adresse IP ni avec « $address »." ;;
    esac
    # Un domaine donné à nouveau remplace l'ancien, sans toucher aux autres réglages.
    {
      echo "SITE_ADDRESS=$address"
      if [ -f .env ]; then grep -v '^SITE_ADDRESS=' .env || true; fi
    } >.env.new
    mv .env.new .env
  fi

  signups=${INSCRIPTIONS:-}
  if [ -z "$signups" ] && ! grep -qs '^INSCRIPTIONS=.' .env; then
    signups=non
    # Sans clavier (installation automatique), le serveur reste fermé.
    if (: </dev/tty) 2>/dev/null; then
      printf "Laisser toute personne qui ouvre l'app créer son coffre sur ce serveur ? [o/N] " >/dev/tty
      read -r answer </dev/tty || answer=
      case $answer in [oO]*) signups=oui ;; esac
    fi
  fi
  if [ -n "$signups" ]; then
    case $signups in oui | non) ;; *) fail "INSCRIPTIONS doit valoir oui ou non." ;; esac
    {
      grep -v '^INSCRIPTIONS=' .env || true
      echo "INSCRIPTIONS=$signups"
    } >.env.new
    mv .env.new .env
  fi

  # Derrière un autre proxy, c'est lui qui connaît l'adresse des visiteurs.
  if grep -qs '^SITE_ADDRESS=:' .env && ! grep -qs '^TRUSTED_PROXIES=' .env; then
    {
      grep '' .env
      echo "TRUSTED_PROXIES=private_ranges"
    } >.env.new
    mv .env.new .env
  fi

  # Les réglages viennent de .env, pas d'une variable qui traînerait dans le terminal.
  unset SITE_ADDRESS INSCRIPTIONS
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
