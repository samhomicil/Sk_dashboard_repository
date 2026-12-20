# ring-poller — reads Ring Alarm mode and history into Azure SQL every 5 minutes, for
# Pulse's pulse_alarm tool. Read only: see jobs/ring-poller/poll.mjs.
#
# A side job like Dockerfile.refresh, not how the app ships. Build it from the repo root with:
#   az acr build -r skwellnessacr -t ring-poller:latest jobs/ring-poller
#
# The job's environment: AZURE_SQL_SERVER, AZURE_SQL_DATABASE, AZURE_SQL_USER,
# AZURE_SQL_PASSWORD, RING_TOKEN_KEY (32 bytes, base64), and RING_REFRESH_TOKEN only on the
# first run or after a re-auth. Optional RING_LOCATION_STORES='{"<ring location id>":"margate"}'.
FROM node:24-slim

ENV NODE_ENV=production
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY poll.mjs ./

CMD ["node", "poll.mjs"]
