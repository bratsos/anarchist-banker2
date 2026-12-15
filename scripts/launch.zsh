#!/bin/zsh
set -euo pipefail
umask 077
cd -- "${0:A:h:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
if command -v fnm >/dev/null; then
  eval "$(fnm env --shell zsh)"
  fnm use 24
fi
if ! command -v node >/dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0])<24?1:0)'; then
  print "Please install Node 24 to run Banker."
  exit 1
fi
if ! command -v pnpm >/dev/null; then
  print "Please install pnpm 9.6 or enable Corepack."
  exit 1
fi
pnpm install --frozen-lockfile
case "$1" in
  local) exec node scripts/local.mjs --open ;;
  deploy) shift; exec node scripts/deploy.mjs "$@" ;;
esac
