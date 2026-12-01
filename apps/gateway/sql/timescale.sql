-- S9: the BMS historian on PostgreSQL + TimescaleDB. The gateway creates all of this itself on first connection
-- (apps/gateway/src/core/store-pg.ts) when its database user may; otherwise a DBA runs this file once and starts the
-- gateway with BMS_PG_MANAGE=false. Then: BMS_PG_URL=postgres://bms:…@host:5432/bms (BMS_HISTORY=postgres is implied).
--
-- Layout (the same as the built-in SQLite store, src/core/store.ts), in a schema of its own:
--   bms.raw  values on change (more than the display resolution) with a 15-minute heartbeat   kept 31 days
--   bms.h1   hourly average, minimum and maximum, written by the gateway from 30-second samples kept 5 years
--   bms.pts  stable numbers for point ids (registry indices change when devices are added; point ids do not)

create extension if not exists timescaledb;
create schema if not exists bms;

create table if not exists bms.pts (
  id  serial primary key,
  key text not null unique
);

create table if not exists bms.raw (
  pid int         not null,
  t   timestamptz not null,
  v   double precision,
  primary key (pid, t)
);

create table if not exists bms.h1 (
  pid int         not null,
  t   timestamptz not null,
  avg double precision,
  min double precision,
  max double precision,
  n   int,
  primary key (pid, t)
);

select create_hypertable('bms.raw', 't', chunk_time_interval => interval '1 day',   if_not_exists => true, migrate_data => true);
select create_hypertable('bms.h1',  't', chunk_time_interval => interval '30 days', if_not_exists => true, migrate_data => true);

-- compress raw values after a week (one point's rows together), drop them after 31 days (raise freely: compressed raw is cheap)
alter table bms.raw set (timescaledb.compress, timescaledb.compress_segmentby = 'pid', timescaledb.compress_orderby = 't');
select add_compression_policy('bms.raw', interval '7 days',  if_not_exists => true);
select add_retention_policy('bms.raw',   interval '31 days', if_not_exists => true);
select add_retention_policy('bms.h1',    interval '5 years', if_not_exists => true);

-- the gateway's user needs to read and write its tables (and use the sequence for new points)
-- grant usage on schema bms to bms;
-- grant select, insert, update, delete on all tables in schema bms to bms;
-- grant usage, select on all sequences in schema bms to bms;

-- what the gateway asks:
--   the value in force at a moment:  select t, v from bms.raw where pid = $1 and t < $2 order by t desc limit 1;
--   a range:                         select t, v from bms.raw where pid = $1 and t >= $2 and t < $3 order by t;
--   hourly figures:                  select t, avg, min, max from bms.h1 where pid = $1 and t >= $2 and t < $3 order by t;
