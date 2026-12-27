create extension if not exists postgis;

create table intersections (
  id          text primary key,
  name        text,
  geom        geography(point, 4326) not null,
  source      text not null check (source in ('osm', 'eptc', 'manual')),
  source_ref  jsonb not null default '{}',
  status      text not null default 'active' check (status in ('active', 'removed')),
  -- Preenchido quando alguém corrige à mão: importação nova não sobrescreve.
  edited_at   timestamptz,
  updated_at  timestamptz not null default now()
);
create index intersections_geom on intersections using gist (geom);

create table observations (
  id              bigint generated always as identity primary key,
  intersection_id text not null references intersections (id) on delete cascade,
  sector          smallint not null check (sector between 0 and 7),
  slot            text not null,
  kind            text not null check (kind in ('pass', 'stop')),
  t               double precision not null,
  sigma           real not null,
  stopped_from    double precision,
  turn            text not null check (turn in ('through', 'left', 'right')),
  -- Código que muda todo dia: serve contra fraude, não segue ninguém de um dia para o outro.
  contributor     text not null,
  local_day       integer not null
);
create index observations_fit on observations (intersection_id, sector, slot, t);
create index observations_cap on observations (contributor, intersection_id, sector, slot);
create index observations_age on observations (t);

create table assessments (
  intersection_id text not null references intersections (id) on delete cascade,
  sector          smallint not null,
  slot            text not null,
  level           text not null,
  confidence      text,
  reasons         jsonb not null default '[]',
  model           jsonb,
  n               integer not null,
  days            integer not null,
  fitted_at       double precision not null,
  primary key (intersection_id, sector, slot)
);

create table audit_log (
  id     bigint generated always as identity primary key,
  at     timestamptz not null default now(),
  action text not null,
  target text not null,
  before jsonb,
  after  jsonb
);
