#!/usr/bin/env bash
# One-time setup for the Schlage lock feed. Run on Sam's Mac from a checkout of this branch:
#
#   bash jobs/lock-poller/setup.sh
#
# It asks for the SQL password and the Schlage Home password at hidden prompts in this
# terminal: neither is echoed, written to a file or sent anywhere but Schlage and Azure.
# It signs in to Schlage from this Mac FIRST, so a wrong password or the wrong account shows
# up here, before anything is built. Re-running it is safe: tables are created only if
# missing, the job is updated if it exists, and a paused poller (rejected password) resumes.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
RG="${RG:-skwellness}"
ACR="${ACR:-skwellnessacr}"
JOB="${JOB:-lock-poller}"
SQL_SERVER="${SQL_SERVER:-skwellness.database.windows.net}"
SQL_DB="${SQL_DB:-master}"
SQL_USER="${SQL_USER:-samhomicil}"
PY="$HERE/.venv/bin/python"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
need() { command -v "$1" >/dev/null || { echo "Needs $1 on this Mac ($2)"; exit 1; }; }
need az "brew install azure-cli"
need python3 "brew install python"
need openssl "it ships with macOS"
az account show >/dev/null 2>&1 || az login >/dev/null

say "1/6  Finding the Container Apps environment the other jobs use"
ENV_ID="$(az containerapp job show -n ring-poller -g "$RG" --query properties.environmentId -o tsv 2>/dev/null || true)"
if [ -z "$ENV_ID" ]; then
  ENV_ID="$(az containerapp env list -g "$RG" --query '[0].id' -o tsv)"
fi
[ -n "$ENV_ID" ] || { echo "No Container Apps environment found in $RG. Set RG=<group> and run again."; exit 1; }
echo "   environment: ${ENV_ID##*/}"

say "2/6  Creating the lock tables (smoothieking.lock_*) if they don't exist"
read -r -s -p "   Azure SQL password for $SQL_USER: " SQL_PW; echo
if [ ! -x "$PY" ]; then
  echo "   making a private Python environment for setup (jobs/lock-poller/.venv)..."
  python3 -m venv "$HERE/.venv"
fi
echo "   installing the poller's packages there (pyschlage, pymssql)..."
"$PY" -m pip install -q --disable-pip-version-check -r "$HERE/requirements.txt"
export SQL_SERVER SQL_DB SQL_USER
SQL_PW="$SQL_PW" "$PY" "$HERE/setup_tool.py" schema

say "3/6  Schlage Home sign-in"
echo "   Use the Schlage Home login that shows the Pines lock in the app (the lock's owner, not a guest)."
read -r -p "   Schlage Home email: " SCHLAGE_USERNAME
read -r -s -p "   Schlage Home password: " SCHLAGE_PASSWORD; echo
MAP="$(SCHLAGE_USERNAME="$SCHLAGE_USERNAME" SCHLAGE_PASSWORD="$SCHLAGE_PASSWORD" "$PY" "$HERE/setup_tool.py" pick)" \
  || { echo "   Nothing was built. Fix the sign-in and run the script again."; exit 1; }
LOCK_KEY="$(openssl rand -base64 32)"

say "4/6  Building the poller image in $ACR"
az acr build -r "$ACR" -t "$JOB:latest" "$HERE" --only-show-errors >/dev/null
echo "   built $ACR.azurecr.io/$JOB:latest"

say "5/6  Creating the job (every 5 minutes, one run at a time)"
REG_ARGS=(--registry-server "$ACR.azurecr.io")
if [ "$(az acr show -n "$ACR" --query adminUserEnabled -o tsv)" = "true" ]; then
  REG_ARGS+=(--registry-username "$(az acr credential show -n "$ACR" --query username -o tsv)"
             --registry-password "$(az acr credential show -n "$ACR" --query 'passwords[0].value' -o tsv)")
else
  REG_ARGS+=(--registry-identity system)
fi
SECRETS=(sql-password="$SQL_PW" schlage-password="$SCHLAGE_PASSWORD" lock-token-key="$LOCK_KEY")
ENVS=(AZURE_SQL_SERVER="$SQL_SERVER" AZURE_SQL_DATABASE="$SQL_DB" AZURE_SQL_USER="$SQL_USER"
      AZURE_SQL_PASSWORD=secretref:sql-password SCHLAGE_USERNAME="$SCHLAGE_USERNAME"
      SCHLAGE_PASSWORD=secretref:schlage-password LOCK_TOKEN_KEY=secretref:lock-token-key
      LOCK_DEVICE_STORES="$MAP")
if az containerapp job show -n "$JOB" -g "$RG" >/dev/null 2>&1; then
  az containerapp job secret set -n "$JOB" -g "$RG" --secrets "${SECRETS[@]}" --only-show-errors >/dev/null
  az containerapp job update -n "$JOB" -g "$RG" --image "$ACR.azurecr.io/$JOB:latest" \
    --set-env-vars "${ENVS[@]}" --only-show-errors >/dev/null
  echo "   updated $JOB"
else
  az containerapp job create -n "$JOB" -g "$RG" --environment "$ENV_ID" \
    --trigger-type Schedule --cron-expression "*/5 * * * *" \
    --parallelism 1 --replica-completion-count 1 --replica-timeout 120 --replica-retry-limit 0 \
    --cpu 0.25 --memory 0.5Gi \
    --image "$ACR.azurecr.io/$JOB:latest" "${REG_ARGS[@]}" \
    --secrets "${SECRETS[@]}" --env-vars "${ENVS[@]}" --only-show-errors >/dev/null
  echo "   created $JOB"
fi
unset SECRETS SCHLAGE_PASSWORD
# A new token key can't open tokens sealed with the old one: start the job's sign-in fresh.
SQL_PW="$SQL_PW" "$PY" "$HERE/setup_tool.py" resume

say "6/6  First run"
az containerapp job start -n "$JOB" -g "$RG" --only-show-errors >/dev/null
echo "   started; checking the result in 90 seconds..."
sleep 90
SQL_PW="$SQL_PW" "$PY" "$HERE/setup_tool.py" status
unset SQL_PW

echo
echo "Done. Once the first line above shows pines and ok, the lock feed is live in Pulse"
echo "(pulse_lock). The saved sign-in takes over from here; the password is used again only"
echo "if Schlage stops taking the saved one."
