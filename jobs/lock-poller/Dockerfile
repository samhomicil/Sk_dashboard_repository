# lock-poller: reads the Schlage lock's state and history into Azure SQL every 5 minutes, for
# Pulse's pulse_lock tool. Read only: see jobs/lock-poller/poll.py.
#
# A side job like jobs/ring-poller, not how the app ships. Build it from the repo root with:
#   az acr build -r skwellnessacr -t lock-poller:latest jobs/lock-poller
#
# The job's environment: AZURE_SQL_SERVER, AZURE_SQL_DATABASE, AZURE_SQL_USER,
# AZURE_SQL_PASSWORD, SCHLAGE_USERNAME, SCHLAGE_PASSWORD, LOCK_TOKEN_KEY (32 bytes, base64)
# and LOCK_DEVICE_STORES='{"<schlage device id>":"pines"}'. setup.sh sets all of them.
# Base pinned like daily-recap's: python:3.12-slim floats to a newer Debian.
FROM python:3.12-slim-bookworm

ENV PYTHONUNBUFFERED=1
WORKDIR /app

COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY poll.py ./

CMD ["python", "poll.py"]
