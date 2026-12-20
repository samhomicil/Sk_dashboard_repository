#!/usr/bin/env bash
# One-time setup for the Ring Alarm feed. Run on Sam's Mac from a checkout of this branch:
#
#   bash jobs/ring-poller/setup.sh
#
# It asks for the SQL password and the Ring refresh token at hidden prompts in this
# terminal: neither is echoed, written to a file or sent anywhere but Azure.
# Re-running it is safe: tables are created only if missing, the job is updated if it exists.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
RG="${RG:-skwellness}"
ACR="${ACR:-skwellnessacr}"
JOB="${JOB:-ring-poller}"
SQL_SERVER="${SQL_SERVER:-skwellness.database.windows.net}"
SQL_DB="${SQL_DB:-master}"
SQL_USER="${SQL_USER:-samhomicil}"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
need() { command -v "$1" >/dev/null || { echo "Needs $1 on this Mac ($2)"; exit 1; }; }
need az "brew install azure-cli"
need npx "brew install node"
need openssl "it ships with macOS"
az account show >/dev/null 2>&1 || az login >/dev/null

say "1/6  Finding the Container Apps environment the other jobs use"
ENV_ID="$(az containerapp job show -n dash-refresh -g "$RG" --query properties.environmentId -o tsv 2>/dev/null || true)"
if [ -z "$ENV_ID" ]; then
  ENV_ID="$(az containerapp env list -g "$RG" --query '[0].id' -o tsv)"
fi
[ -n "$ENV_ID" ] || { echo "No Container Apps environment found in $RG. Set RG=<group> and run again."; exit 1; }
echo "   environment: ${ENV_ID##*/}"

say "2/6  Creating the Ring tables (smoothieking.ring_*) if they don't exist"
read -r -s -p "   Azure SQL password for $SQL_USER: " SQL_PW; echo
echo "   installing the poller's packages here (mssql, ring-client-api)..."
(cd "$HERE" && npm ci --omit=dev --silent --no-audit --no-fund)
export SQL_SERVER SQL_DB SQL_USER
SQL_PW="$SQL_PW" node "$HERE/sql.mjs" schema

say "3/6  Ring sign-in"
# The token is read from the clipboard, not typed at a prompt: macOS Terminal accepts about
# 1,000 characters on one input line and a Ring refresh token is longer, so a paste overflows.
echo "   If a Ring refresh token is already on screen, copy it now (the part inside the quotes)."
read -r -p "   Press Enter to use the token on your clipboard, or type login and Enter to sign in to Ring first: " ANS
if [ "$ANS" = "login" ]; then
  "$HERE/node_modules/.bin/ring-auth-cli" || true
  read -r -p "   Copy the refresh token (inside the quotes), then press Enter: " _
fi
RING_TOKEN="$(pbpaste | tr -d '"[:space:]')"
case "$RING_TOKEN" in ey*) ;; *) RING_TOKEN="";; esac
[ "${#RING_TOKEN}" -gt 40 ] || { echo "   The clipboard doesn't hold a refresh token. Run the script again."; exit 1; }
printf '' | pbcopy     # don't leave the token on the clipboard
echo "   token read (${#RING_TOKEN} characters), clipboard cleared"
RING_KEY="$(openssl rand -base64 32)"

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
SECRETS=(sql-password="$SQL_PW" ring-token-key="$RING_KEY" ring-refresh-token="$RING_TOKEN")
ENVS=(AZURE_SQL_SERVER="$SQL_SERVER" AZURE_SQL_DATABASE="$SQL_DB" AZURE_SQL_USER="$SQL_USER"
      AZURE_SQL_PASSWORD=secretref:sql-password RING_TOKEN_KEY=secretref:ring-token-key
      RING_REFRESH_TOKEN=secretref:ring-refresh-token)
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
unset SECRETS RING_TOKEN

say "6/6  First run"
az containerapp job start -n "$JOB" -g "$RG" --only-show-errors >/dev/null
echo "   started; checking the result in 90 seconds..."
sleep 90
SQL_PW="$SQL_PW" node "$HERE/sql.mjs" status
unset SQL_PW

echo
echo "Done. In the Ring app, Control Center > Authorized Devices should now list \"Pulse\"."
echo "Once the line above shows ok and a mode for margate, the stored token takes over;"
echo "remove the bootstrap token with:"
echo "  az containerapp job update -n $JOB -g $RG --remove-env-vars RING_REFRESH_TOKEN && \\"
echo "  az containerapp job secret remove -n $JOB -g $RG --secret-names ring-refresh-token"
