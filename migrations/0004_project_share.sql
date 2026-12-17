-- Public read-only share links for karaoke projects.
-- At most one active link per (user_id, project_id); re-enabling rotates the token.

create table "project_share" (
  "token" text not null primary key,
  "user_id" text not null references "user" ("id") on delete cascade,
  "project_id" text not null,
  "created_at" integer not null
);

create unique index "project_share_user_project_idx"
  on "project_share" ("user_id", "project_id");
