-- Cloud version history for synced projects.
-- Tracks optimistic revision numbers on project heads and stores immutable
-- snapshots in project_version for auto checkpoints, named versions, imports,
-- restores, and preserved sync conflicts.

alter table "project" add column "revision" integer not null default 0;

create table "project_version" (
  "id" text not null primary key,
  "owner_id" text not null references "user" ("id") on delete cascade,
  "project_id" text not null,
  "revision" integer not null,
  "parent_version_id" text references "project_version" ("id") on delete set null,
  "restored_from_version_id" text references "project_version" ("id") on delete set null,
  "author_id" text not null references "user" ("id") on delete cascade,
  "author_name" text not null default '',
  "kind" text not null,
  "label" text,
  "created_at" integer not null,
  "data" text not null,
  "text_preview" text not null default '',
  "char_count" integer not null default 0
);

create index "project_version_owner_project_created_idx"
  on "project_version" ("owner_id", "project_id", "created_at" desc, "revision" desc);

create index "project_version_owner_project_revision_idx"
  on "project_version" ("owner_id", "project_id", "revision" desc);
