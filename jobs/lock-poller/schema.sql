-- Schlage lock feed: tables written by jobs/lock-poller, read by /api/lock (pulse_lock).
-- Run once against the smoothieking schema before the first poll. Safe to re-run.

-- The Schlage sign-in kept between runs: Cognito access, id and refresh tokens as one JSON
-- document, AES-256-GCM with the job's LOCK_TOKEN_KEY secret. The password itself stays a
-- job secret and is used only when the refresh token stops working.
IF OBJECT_ID('smoothieking.lock_auth') IS NULL
CREATE TABLE smoothieking.lock_auth (
  id              tinyint        NOT NULL CONSTRAINT pk_lock_auth PRIMARY KEY CHECK (id = 1),
  tokens_enc      nvarchar(max)  NULL,       -- null after a rejected sign-in clears it
  updated_at      datetime2(0)   NOT NULL,   -- UTC
  auth_failed_at  datetime2(0)   NULL,       -- UTC, set when Schlage rejects the password; polling pauses
  last_error      nvarchar(1000) NULL
);

-- One row per lock per poll: the freshness log, and where "state now" comes from.
IF OBJECT_ID('smoothieking.lock_poll_runs') IS NULL
CREATE TABLE smoothieking.lock_poll_runs (
  id           bigint IDENTITY  NOT NULL CONSTRAINT pk_lock_poll_runs PRIMARY KEY,
  run_at       datetime2(0)     NOT NULL,    -- UTC
  store        varchar(16)      NULL,        -- null when the run failed before reaching a lock
  device_id    varchar(64)      NULL,
  lock_name    nvarchar(64)     NULL,        -- the name given to the lock in the Schlage Home app
  is_locked    bit              NULL,        -- null when Schlage can't tell (lock offline)
  is_jammed    bit              NULL,
  battery      int              NULL,        -- 0 to 100
  connected    bit              NULL,        -- the lock is on Wi-Fi
  ok           bit              NOT NULL,
  error        nvarchar(1000)   NULL
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_lock_poll_runs_store_run')
CREATE INDEX ix_lock_poll_runs_store_run ON smoothieking.lock_poll_runs (store, run_at DESC);

-- Every entry in the lock's own history (lock, unlock, jam, bad codes, battery), at the
-- lock's own time to the second. Keyed on a hash of the entry, so re-reading the same page
-- of history every 5 minutes adds nothing twice.
IF OBJECT_ID('smoothieking.lock_events') IS NULL
CREATE TABLE smoothieking.lock_events (
  log_key         char(64)       NOT NULL CONSTRAINT pk_lock_events PRIMARY KEY,  -- sha256 of device + entry
  store           varchar(16)    NOT NULL,
  device_id       varchar(64)    NOT NULL,
  occurred_at     datetime2(0)   NOT NULL,   -- UTC, the lock's own time
  business_date   date           NOT NULL,   -- America/New_York
  minute_of_day   int            NOT NULL,   -- minutes after midnight ET, as on the Now screen
  event_code      int            NOT NULL,   -- Schlage's code (pyschlage LOG_EVENT_TYPES)
  event_type      varchar(16)    NOT NULL,   -- unlocked | locked | jammed | keypad_disabled | forced_entry | battery_low | battery_replaced | door_opened | door_closed | other
  method          varchar(16)    NULL,       -- keypad | thumbturn | one_touch | app | remote | key | auto | schedule | fob | apple | button | lever | linked
  actor_name      nvarchar(128)  NULL,       -- the keypad code's name or the app user's name; never the code itself
  message         nvarchar(64)   NOT NULL,   -- Schlage's wording, e.g. "Unlocked by keypad"
  access_code_id  varchar(64)    NULL,
  accessor_id     varchar(64)    NULL,
  first_seen      datetime2(0)   NOT NULL    -- UTC, the poll that copied it
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_lock_events_store_date')
CREATE INDEX ix_lock_events_store_date ON smoothieking.lock_events (store, business_date, occurred_at);
