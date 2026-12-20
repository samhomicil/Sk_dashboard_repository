-- Ring Alarm feed: tables written by jobs/ring-poller, read by /api/alarm (pulse_alarm).
-- Run once against the smoothieking schema before the first poll. Safe to re-run.

IF OBJECT_ID('smoothieking.ring_auth') IS NULL
CREATE TABLE smoothieking.ring_auth (
  id              tinyint        NOT NULL CONSTRAINT pk_ring_auth PRIMARY KEY CHECK (id = 1),
  token_enc       nvarchar(max)  NOT NULL,   -- AES-256-GCM, key in the job's RING_TOKEN_KEY secret
  updated_at      datetime2(0)   NOT NULL,   -- UTC, last rotation
  auth_failed_at  datetime2(0)   NULL,       -- UTC, set when Ring rejects the token; polling pauses until a new token lands
  last_error      nvarchar(1000) NULL
);

-- One row per store per poll: the freshness log, and where "mode now" comes from.
IF OBJECT_ID('smoothieking.ring_poll_runs') IS NULL
CREATE TABLE smoothieking.ring_poll_runs (
  id           bigint IDENTITY  NOT NULL CONSTRAINT pk_ring_poll_runs PRIMARY KEY,
  run_at       datetime2(0)     NOT NULL,    -- UTC
  store        varchar(16)      NULL,        -- null when the run failed before reaching a location
  location_id  varchar(64)      NULL,
  mode         varchar(8)       NULL,        -- Ring's AlarmMode: all (Away), some (Home), none (Disarmed)
  ok           bit              NOT NULL,
  error        nvarchar(1000)   NULL
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_ring_poll_runs_store_run')
CREATE INDEX ix_ring_poll_runs_store_run ON smoothieking.ring_poll_runs (store, run_at DESC);

-- Every arm and disarm. v1 detects them by comparing each poll's mode with the last one,
-- so occurred_at is when the change was SEEN; it happened between window_from and occurred_at.
IF OBJECT_ID('smoothieking.ring_alarm_events') IS NULL
CREATE TABLE smoothieking.ring_alarm_events (
  id             bigint IDENTITY NOT NULL CONSTRAINT pk_ring_alarm_events PRIMARY KEY,
  store          varchar(16)     NOT NULL,
  location_id    varchar(64)     NOT NULL,
  occurred_at    datetime2(0)    NOT NULL,   -- UTC
  window_from    datetime2(0)    NULL,       -- UTC, the previous poll; null for history-sourced rows
  business_date  date            NOT NULL,   -- America/New_York
  minute_of_day  int             NOT NULL,   -- minutes after midnight ET, as on the Now screen
  event_type     varchar(16)     NOT NULL,   -- disarmed | armed_home | armed_away
  from_mode      varchar(8)      NULL,
  to_mode        varchar(8)      NOT NULL,
  detected_via   varchar(8)      NOT NULL,   -- poll | history
  actor_name     nvarchar(128)   NULL,       -- keypad code or app user, once the history parser fills it
  actor_source   varchar(16)     NULL,
  created_at     datetime2(0)    NOT NULL CONSTRAINT df_ring_alarm_events_created DEFAULT SYSUTCDATETIME()
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_ring_alarm_events_store_date')
CREATE INDEX ix_ring_alarm_events_store_date ON smoothieking.ring_alarm_events (store, business_date, occurred_at);

-- Ring's own history events, kept whole. Their shape is undocumented; the parser that adds
-- names to ring_alarm_events gets written from real rows in here (see the README).
IF OBJECT_ID('smoothieking.ring_history_raw') IS NULL
CREATE TABLE smoothieking.ring_history_raw (
  hash         char(64)       NOT NULL CONSTRAINT pk_ring_history_raw PRIMARY KEY,  -- sha256 of payload
  store        varchar(16)    NOT NULL,
  location_id  varchar(64)    NOT NULL,
  payload      nvarchar(max)  NOT NULL,
  first_seen   datetime2(0)   NOT NULL
);

-- Every door opening and closing, from Ring's own history: a contact sensor's "fault" impulse
-- is the door opening, "clear" is it closing. Exact to the second (Ring's eventOccurredTsMs).
-- Margate never arms its alarm, so the doors are its open and close signal.
IF OBJECT_ID('smoothieking.ring_door_events') IS NULL
CREATE TABLE smoothieking.ring_door_events (
  event_id       varchar(64)    NOT NULL CONSTRAINT pk_ring_door_events PRIMARY KEY,  -- Ring's context.eventId
  store          varchar(16)    NOT NULL,
  location_id    varchar(64)    NOT NULL,
  door           nvarchar(64)   NOT NULL,   -- "Back Door", "Front Door": the sensor's name, or its room when the name is generic
  device_name    nvarchar(64)   NULL,       -- the sensor's own name in Ring
  action         varchar(8)     NOT NULL,   -- open | close
  occurred_at    datetime2(3)   NOT NULL,   -- UTC
  business_date  date           NOT NULL,   -- America/New_York
  minute_of_day  int            NOT NULL,   -- minutes after midnight ET, as on the Now screen
  created_at     datetime2(0)   NOT NULL CONSTRAINT df_ring_door_events_created DEFAULT SYSUTCDATETIME()
);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'ix_ring_door_events_store_date')
CREATE INDEX ix_ring_door_events_store_date ON smoothieking.ring_door_events (store, business_date, occurred_at);
