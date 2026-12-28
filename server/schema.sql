CREATE TABLE IF NOT EXISTS projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL,
  goal text NOT NULL DEFAULT '', description text NOT NULL DEFAULT '', "dueDate" date,
  status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','completed','cancelled')),
  version integer NOT NULL DEFAULT 1, "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(), "deletedAt" timestamptz
);
CREATE TABLE IF NOT EXISTS tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL,
  description text NOT NULL DEFAULT '', priority text CHECK(priority IN ('high','medium','low')),
  "planDate" date, "dueDate" date, "completedAt" timestamptz,
  "projectId" uuid REFERENCES projects(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','completed','cancelled')),
  version integer NOT NULL DEFAULT 1, "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(), "deletedAt" timestamptz
);
CREATE TABLE IF NOT EXISTS milestones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL,
  "dueDate" date, "projectId" uuid NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','completed')),
  version integer NOT NULL DEFAULT 1, "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(), "deletedAt" timestamptz
);
CREATE TABLE IF NOT EXISTS reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "taskId" uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  "scheduledAt" timestamptz NOT NULL, zone text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed','void','missed','unknown','skipped')),
  "sentAt" timestamptz, "claimedAt" timestamptz, delayed boolean DEFAULT false, error text,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS current_reminder ON reminders("taskId") WHERE status <> 'void';
CREATE INDEX IF NOT EXISTS due_reminders ON reminders ("scheduledAt") WHERE status='pending';
CREATE TABLE IF NOT EXISTS memories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), title text NOT NULL,
  scope text NOT NULL DEFAULT '', "validFrom" date, "validUntil" date, source text NOT NULL,
  status text NOT NULL DEFAULT 'confirmed' CHECK(status IN ('confirmed','candidate')),
  "confirmedAt" timestamptz,
  version integer NOT NULL DEFAULT 1, "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(), "deletedAt" timestamptz
);
CREATE TABLE IF NOT EXISTS tags (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text UNIQUE NOT NULL);
CREATE TABLE IF NOT EXISTS memory_tags (
  "memoryId" uuid REFERENCES memories(id) ON DELETE CASCADE, "tagId" uuid REFERENCES tags(id),
  PRIMARY KEY("memoryId","tagId")
);
CREATE TABLE IF NOT EXISTS conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), text text NOT NULL, summary text, error text,
  status text NOT NULL DEFAULT 'generating', "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS proposals (
  id uuid PRIMARY KEY, "conversationId" uuid NOT NULL REFERENCES conversations(id),
  kind text NOT NULL, op text NOT NULL, "targetId" uuid, before jsonb, changes jsonb NOT NULL,
  evidence text NOT NULL, "dependsOn" uuid REFERENCES proposals(id) DEFERRABLE INITIALLY DEFERRED,
  guards jsonb NOT NULL, status text NOT NULL DEFAULT 'pending', error text, receipt jsonb,
  ordinal integer NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), "proposalId" uuid NOT NULL UNIQUE REFERENCES proposals(id),
  decision text NOT NULL, "createdAt" timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE approvals ADD COLUMN IF NOT EXISTS automatic boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS approval_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled text[] NOT NULL DEFAULT '{}',
  revision uuid NOT NULL DEFAULT gen_random_uuid()
);
CREATE TABLE IF NOT EXISTS receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), actor text NOT NULL, kind text NOT NULL, op text NOT NULL,
  "targetId" uuid NOT NULL, title text NOT NULL, "proposalId" uuid UNIQUE REFERENCES proposals(id),
  before jsonb, after jsonb, "createdAt" timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS candidates uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS "focusId" uuid;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS selection jsonb;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS "proposalIssues" jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS "proposalBatchCount" integer NOT NULL DEFAULT 1;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS "noteBatch" jsonb;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS "dayPlan" jsonb;

-- Multi-turn chat threads bind each topic to its own CLI session/conversation ID.
CREATE TABLE IF NOT EXISTS chat_threads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL DEFAULT '新对话' CHECK (length(btrim(title)) BETWEEN 1 AND 80),
  provider text NOT NULL DEFAULT 'codex',
  "cliSessionId" text,
  "cliSessions" jsonb NOT NULL DEFAULT '{}'::jsonb,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "archivedAt" timestamptz
);
-- An epoch separates work history and invalidates requests from old tabs after a permission change.
ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS "agentMode" text NOT NULL DEFAULT 'readonly'
  CHECK ("agentMode" IN ('readonly','work','native'));
ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS "agentEpoch" uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS "nativeActive" boolean NOT NULL DEFAULT false;

-- Sidebar organization is independent of the CLI session and directory grants.
-- Neither removing a section nor permanently removing a project deletes chats.
CREATE TABLE IF NOT EXISTS chat_sections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 60),
  "sidebarRank" integer, "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS chat_sections_title ON chat_sections (lower(title));
CREATE TABLE IF NOT EXISTS chat_sidebar_projects (
  id uuid PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  "sidebarRank" integer, "createdAt" timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS "projectId" uuid REFERENCES projects(id) ON DELETE SET NULL;
ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS "sectionId" uuid REFERENCES chat_sections(id) ON DELETE SET NULL;
ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS "pinnedAt" timestamptz;
ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS "sidebarRank" integer;
-- Older releases used archivedAt for deletion. Only explicit archives have hiddenAt too.
ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS "hiddenAt" timestamptz;
CREATE INDEX IF NOT EXISTS chat_threads_by_project ON chat_threads ("projectId") WHERE "projectId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS chat_threads_by_section ON chat_threads ("sectionId") WHERE "sectionId" IS NOT NULL;

ALTER TABLE conversations ADD COLUMN IF NOT EXISTS "agentMode" text NOT NULL DEFAULT 'readonly'
  CHECK ("agentMode" IN ('readonly','work','native'));
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='conversations'::regclass AND
      conname='conversations_agentMode_check' AND pg_get_constraintdef(oid) NOT LIKE '%native%') THEN
    ALTER TABLE conversations DROP CONSTRAINT "conversations_agentMode_check";
    ALTER TABLE conversations ADD CONSTRAINT "conversations_agentMode_check"
      CHECK ("agentMode" IN ('readonly','work','native'));
  END IF;
END $$;
-- The global state only needs message text and short metadata. Keep native
-- session bindings, rich activity and binary results out of /state, and
-- separate from the constrained sessions used for proposals and voice.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS "nativeInfo" jsonb;
CREATE TABLE IF NOT EXISTS native_chat (
  "conversationId" uuid PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  "sessionId" text, "remoteTurn" text, cwd text NOT NULL,
  content jsonb NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS native_chat_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "conversationId" uuid NOT NULL REFERENCES native_chat("conversationId") ON DELETE CASCADE,
  mime text NOT NULL, content bytea NOT NULL
);
CREATE INDEX IF NOT EXISTS native_assets_by_turn ON native_chat_assets ("conversationId");
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS "agentEpoch" uuid;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS "agentSteps" jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS "threadId" uuid REFERENCES chat_threads(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS conversations_by_thread ON conversations ("threadId", "createdAt");
CREATE INDEX IF NOT EXISTS chat_threads_active ON chat_threads ("updatedAt" DESC) WHERE "archivedAt" IS NULL;
DO $$
DECLARE
  legacy_id uuid;
  legacy_provider text;
  legacy_created timestamptz;
  legacy_updated timestamptz;
BEGIN
  IF EXISTS (SELECT 1 FROM conversations WHERE "threadId" IS NULL) THEN
    SELECT
      COALESCE((SELECT selection->>'provider' FROM conversations WHERE "threadId" IS NULL ORDER BY "createdAt" DESC LIMIT 1), 'codex'),
      MIN("createdAt"),
      MAX("createdAt")
    INTO legacy_provider, legacy_created, legacy_updated
    FROM conversations WHERE "threadId" IS NULL;
    INSERT INTO chat_threads (title, provider, "createdAt", "updatedAt")
    VALUES ('历史对话', COALESCE(legacy_provider, 'codex'), COALESCE(legacy_created, now()), COALESCE(legacy_updated, now()))
    RETURNING id INTO legacy_id;
    UPDATE conversations SET "threadId" = legacy_id WHERE "threadId" IS NULL;
  END IF;
END $$;

-- One local profile. NULL delegates that option to the CLI.
CREATE TABLE IF NOT EXISTS model_defaults (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  model text,
  effort text
);
INSERT INTO model_defaults (effort) VALUES ('low') ON CONFLICT (singleton) DO NOTHING;
ALTER TABLE model_defaults ADD COLUMN IF NOT EXISTS provider text NOT NULL DEFAULT 'codex';

-- Attachment bytes are never part of a conversation list or a prompt. Retries link the original.
CREATE TABLE IF NOT EXISTS attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  path text NOT NULL,
  content bytea NOT NULL,
  size integer GENERATED ALWAYS AS (octet_length(content)) STORED,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS conversation_attachments (
  "conversationId" uuid REFERENCES conversations(id) ON DELETE CASCADE,
  "attachmentId" uuid REFERENCES attachments(id),
  ordinal integer NOT NULL,
  mode text NOT NULL DEFAULT 'pending' CHECK (mode IN ('pending','text','image','file')),
  note text,
  PRIMARY KEY ("conversationId", ordinal),
  UNIQUE ("conversationId","attachmentId")
);

-- Manual uploads stay local, including after unlinking. Keep ownership until a
-- confirmed purge of the task or project, when unreferenced originals can be reclaimed.
CREATE TABLE IF NOT EXISTS task_uploads (
  "taskId" uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  "attachmentId" uuid NOT NULL REFERENCES attachments(id),
  "linkedAt" timestamptz NOT NULL DEFAULT now(),
  ordinal integer NOT NULL,
  PRIMARY KEY ("taskId","attachmentId")
);
-- Project uploads remain independent of any associated task files.
CREATE TABLE IF NOT EXISTS project_uploads (
  "projectId" uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  "attachmentId" uuid NOT NULL REFERENCES attachments(id),
  "linkedAt" timestamptz NOT NULL DEFAULT now(),
  ordinal integer NOT NULL,
  removed boolean NOT NULL DEFAULT false,
  PRIMARY KEY ("projectId","attachmentId")
);
-- A removal hides older links for one record. A later approved attachment has a newer version.
CREATE TABLE IF NOT EXISTS task_file_removals (
  "taskId" uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  "attachmentId" uuid NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  "throughVersion" integer NOT NULL,
  PRIMARY KEY ("taskId","attachmentId")
);
CREATE TABLE IF NOT EXISTS project_file_removals (
  "projectId" uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  "attachmentId" uuid NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  "throughVersion" integer NOT NULL,
  PRIMARY KEY ("projectId","attachmentId")
);

-- Only the successful receipt identifies the actual new or edited record.
-- Older proposals without an explicit selection inherit their own turn's files.
CREATE OR REPLACE VIEW approved_file_links AS
SELECT r.kind, r."targetId", ca."attachmentId", ca."conversationId", p.id AS "proposalId",
  r."createdAt" AS "linkedAt", ca.ordinal, COALESCE((r.after->>'version')::integer, 0) AS version
FROM receipts r
JOIN proposals p ON p.id=r."proposalId" AND p.kind=r.kind AND p.op=r.op AND p.status='executed'
JOIN conversation_attachments ca ON ca."conversationId"=p."conversationId"
WHERE ((r.kind='task' AND r.op IN ('create','update','attach','complete','cancel'))
    OR (r.kind IN ('project','learningPlan','learningEntry','learningCard') AND r.op IN ('create','update','attach')))
  AND (NOT (p.guards ? 'attachmentIds') OR (p.guards->'attachmentIds') ? ca."attachmentId"::text);

CREATE OR REPLACE VIEW task_attachments AS
WITH links AS (
  SELECT t.id AS "taskId", a."attachmentId", a."conversationId", a."proposalId", a."linkedAt", a.ordinal, a.version
  FROM approved_file_links a JOIN tasks t ON t.id=a."targetId" WHERE a.kind='task'
  UNION ALL
  SELECT "taskId", "attachmentId", NULL, NULL, "linkedAt", ordinal, 0 FROM task_uploads
)
SELECT DISTINCT ON (l."taskId", l."attachmentId")
  l."taskId", l."attachmentId", l."conversationId", l."proposalId", l."linkedAt", l.ordinal
FROM links l LEFT JOIN task_file_removals m USING ("taskId", "attachmentId")
WHERE m."throughVersion" IS NULL OR l.version > m."throughVersion"
ORDER BY l."taskId", l."attachmentId", l."linkedAt", l."proposalId";

CREATE OR REPLACE VIEW project_attachments AS
WITH links AS (
  SELECT p.id AS "projectId", a."attachmentId", a."conversationId", a."proposalId", a."linkedAt", a.ordinal, a.version
  FROM approved_file_links a JOIN projects p ON p.id=a."targetId" WHERE a.kind='project'
  UNION ALL
  SELECT "projectId", "attachmentId", NULL, NULL, "linkedAt", ordinal, 0 FROM project_uploads WHERE NOT removed
)
SELECT DISTINCT ON (l."projectId", l."attachmentId")
  l."projectId", l."attachmentId", l."conversationId", l."proposalId", l."linkedAt", l.ordinal
FROM links l LEFT JOIN project_file_removals m USING ("projectId", "attachmentId")
WHERE m."throughVersion" IS NULL OR l.version > m."throughVersion"
ORDER BY l."projectId", l."attachmentId", l."linkedAt", l."proposalId";

-- Suggestions are computed from real reschedules. Persist only explicit user decisions.
CREATE INDEX IF NOT EXISTS recent_task_reschedules ON receipts ("createdAt" DESC)
WHERE kind='task' AND op='update' AND (before->>'remindAt') IS DISTINCT FROM (after->>'remindAt');
CREATE TABLE IF NOT EXISTS observation_decisions (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  key text NOT NULL,
  revision text NOT NULL,
  decision text NOT NULL CHECK (decision IN ('confirm','ignore','restore')),
  "memoryId" uuid REFERENCES memories(id) ON DELETE SET NULL,
  "receiptIds" uuid[] NOT NULL DEFAULT '{}',
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE (key,revision)
);
CREATE INDEX IF NOT EXISTS observation_latest ON observation_decisions (key,id DESC);
-- Non-reminder suggestions have no receipt snapshot. Keep the exact examples
-- reviewed by the user, and remove them with the confirmed memory on purge.
CREATE TABLE IF NOT EXISTS observation_evidence (
  "memoryId" uuid PRIMARY KEY REFERENCES memories(id) ON DELETE CASCADE,
  evidence jsonb NOT NULL CHECK (jsonb_typeof(evidence) = 'array')
);

-- Each occurrence is an ordinary task. The series holds the schedule and only
-- the reusable fields, independent of any edits or attachments on one task.
CREATE TABLE IF NOT EXISTS task_series (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule text NOT NULL, anchor date NOT NULL, template jsonb NOT NULL,
  "projectId" uuid REFERENCES projects(id) ON DELETE SET NULL,
  active boolean NOT NULL DEFAULT true, version int NOT NULL DEFAULT 1,
  "headIndex" int NOT NULL DEFAULT 1, "nextDate" date, "generateOn" date
);
CREATE INDEX IF NOT EXISTS due_series ON task_series ("generateOn") WHERE active;
-- Hourly series use Beijing wall times alongside the existing date columns.
-- A null generation time keeps the start-of-day behavior of calendar rules.
ALTER TABLE task_series ADD COLUMN IF NOT EXISTS "nextTime" text;
ALTER TABLE task_series ADD COLUMN IF NOT EXISTS "generateTime" text;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "seriesId" uuid REFERENCES task_series(id);
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "seriesIndex" integer;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "occurrenceDate" date;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "occurrenceTime" text;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "repeatRule" text;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "repeatUntil" text;
CREATE UNIQUE INDEX IF NOT EXISTS occurrence_index ON tasks ("seriesId","seriesIndex") WHERE "seriesId" IS NOT NULL;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='receipts'::regclass
      AND conname='receipts_actor_check' AND pg_get_constraintdef(oid) NOT LIKE '%system%') THEN
    ALTER TABLE receipts DROP CONSTRAINT receipts_actor_check;
    ALTER TABLE receipts ADD CONSTRAINT receipts_actor_check CHECK(actor IN ('manual','ai','system'));
  END IF;
END $$;

-- A NULL source represents the local user. Two people can share several
-- explicitly named relationships, independent of the order of the endpoints.
CREATE TABLE IF NOT EXISTS people (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL, organization text NOT NULL DEFAULT '', "jobTitle" text NOT NULL DEFAULT '',
  phone text NOT NULL DEFAULT '', email text NOT NULL DEFAULT '', handle text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '', version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "deletedAt" timestamptz
);
CREATE TABLE IF NOT EXISTS relations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "fromId" uuid REFERENCES people(id) ON DELETE RESTRICT,
  "toId" uuid NOT NULL REFERENCES people(id) ON DELETE RESTRICT,
  title text NOT NULL, description text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1, "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(), "deletedAt" timestamptz,
  CHECK ("fromId" IS DISTINCT FROM "toId")
);
CREATE INDEX IF NOT EXISTS relations_source ON relations("fromId");
CREATE INDEX IF NOT EXISTS relations_target ON relations("toId");
CREATE UNIQUE INDEX IF NOT EXISTS unique_person_relation ON relations
  (LEAST("fromId","toId"),GREATEST("fromId","toId"),lower(btrim(title)))
  WHERE "deletedAt" IS NULL;

-- Shared definitions have a stable identity. Values belong to one contact,
-- including while it is in the trash. Only purging that contact cascades.
CREATE TABLE IF NOT EXISTS person_fields (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  canonical text NOT NULL UNIQUE,
  archived boolean NOT NULL DEFAULT false, version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS person_field_values (
  "personId" uuid NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  "fieldId" uuid NOT NULL REFERENCES person_fields(id) ON DELETE RESTRICT,
  value text NOT NULL CHECK (length(value) BETWEEN 1 AND 4000),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("personId","fieldId")
);
CREATE INDEX IF NOT EXISTS person_fields_by_usage ON person_field_values ("fieldId");

-- Reuse existing relationship names, including those hidden in the trash.
-- Match the original case-insensitive uniqueness rule; never combine edges.
CREATE TABLE IF NOT EXISTS relation_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  archived boolean NOT NULL DEFAULT false, version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(), "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS unique_relation_type ON relation_types (lower(btrim(name)));
ALTER TABLE relations ADD COLUMN IF NOT EXISTS "typeId" uuid REFERENCES relation_types(id) ON DELETE RESTRICT;
INSERT INTO relation_types (name)
  SELECT DISTINCT ON (lower(btrim(title))) title
  FROM relations WHERE "typeId" IS NULL ORDER BY lower(btrim(title)), "createdAt", id
  ON CONFLICT DO NOTHING;
UPDATE relations r SET "typeId"=t.id, title=t.name
  FROM relation_types t WHERE r."typeId" IS NULL AND lower(btrim(r.title))=lower(btrim(t.name));
ALTER TABLE relations ALTER COLUMN "typeId" SET NOT NULL;
CREATE INDEX IF NOT EXISTS relations_by_type ON relations ("typeId");

-- One-time classification of legacy names; never reclassify renamed or converted fields.
ALTER TABLE person_fields ADD COLUMN IF NOT EXISTS type text;
UPDATE person_fields SET type=CASE WHEN canonical IN ('生日','出生日期','birthday') THEN 'birthday' ELSE 'text' END
WHERE type IS NULL;
ALTER TABLE person_fields ALTER COLUMN type SET DEFAULT 'text', ALTER COLUMN type SET NOT NULL;
ALTER TABLE person_fields ADD COLUMN IF NOT EXISTS options text[] NOT NULL DEFAULT '{}';
-- A null override inherits the shared defaults, [] explicitly turns this birthday off.
ALTER TABLE person_field_values ADD COLUMN IF NOT EXISTS alerts jsonb;
CREATE TABLE IF NOT EXISTS birthday_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton), id uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  version integer NOT NULL DEFAULT 1, alerts jsonb NOT NULL, "plannedOn" date
);
CREATE TABLE IF NOT EXISTS birthday_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "personId" uuid NOT NULL, "fieldId" uuid NOT NULL, birthday date NOT NULL,
  days integer NOT NULL CHECK(days BETWEEN 0 AND 365), "scheduledAt" timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','failed','missed','unknown','skipped')),
  "sentAt" timestamptz, "claimedAt" timestamptz, delayed boolean NOT NULL DEFAULT false, error text,
  FOREIGN KEY ("personId","fieldId") REFERENCES person_field_values("personId","fieldId") ON DELETE CASCADE,
  UNIQUE ("personId","fieldId",birthday,"scheduledAt")
);
CREATE INDEX IF NOT EXISTS due_birthdays ON birthday_reminders ("scheduledAt") WHERE status='pending';

-- Only untouched factory settings follow the new defaults. A saved preference
-- (even an explicit copy of the old defaults) has a higher version.
DO $$
DECLARE
  initial_alerts CONSTANT jsonb := '[{"days":7,"time":"08:00"},{"days":1,"time":"08:00"}]';
  lead_change CONSTANT interval := (7 - 1) * interval '24 hours';
BEGIN
  INSERT INTO birthday_config(alerts) VALUES (initial_alerts) ON CONFLICT DO NOTHING;
  UPDATE birthday_config SET alerts=initial_alerts,version=version+1,"plannedOn"=NULL
    WHERE version=1 AND alerts='[{"days":10,"time":"08:00"},{"days":1,"time":"08:00"},{"days":0,"time":"08:00"}]';
  IF NOT FOUND THEN RETURN; END IF;

  UPDATE people SET version=version+1,"updatedAt"=now() WHERE id IN
    (SELECT v."personId" FROM person_field_values v JOIN person_fields f ON f.id=v."fieldId"
     WHERE f.type='birthday' AND v.alerts IS NULL);
  DELETE FROM birthday_reminders r USING person_field_values v
    WHERE r."personId"=v."personId" AND r."fieldId"=v."fieldId" AND v.alerts IS NULL
      AND r.status='pending' AND r.days IN (10,0);
  -- Reuse the existing one-day schedule, including its resolved lunar dates.
  -- The first daily top-up fills any missing years without replaying old alerts.
  INSERT INTO birthday_reminders ("personId","fieldId",birthday,days,"scheduledAt")
    SELECT r."personId",r."fieldId",r.birthday,7,r."scheduledAt" - lead_change
    FROM birthday_reminders r JOIN person_field_values v USING ("personId","fieldId")
    JOIN people p ON p.id=r."personId" JOIN person_fields f ON f.id=r."fieldId"
    WHERE v.alerts IS NULL AND p."deletedAt" IS NULL AND NOT f.archived AND f.type='birthday'
      AND r.status='pending' AND r.days=1 AND r."scheduledAt" >= date_trunc('minute',now()) + lead_change
    ON CONFLICT DO NOTHING;
END $$;

-- Learning module: plans, ordered stages, evidence/reflection entries, and persistent focus/Pomodoro sessions.
CREATE TABLE IF NOT EXISTS learning_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  goal text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  "startDate" date,
  "targetDate" date,
  "weeklyGoalMinutes" integer CHECK ("weeklyGoalMinutes" IS NULL OR ("weeklyGoalMinutes" BETWEEN 1 AND 10080)),
  "weeklyGoalDays" integer CHECK ("weeklyGoalDays" IS NULL OR ("weeklyGoalDays" BETWEEN 1 AND 7)),
  "completedAt" timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused','completed','cancelled')),
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "deletedAt" timestamptz
);
CREATE TABLE IF NOT EXISTS learning_stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "planId" uuid NOT NULL REFERENCES learning_plans(id) ON DELETE RESTRICT,
  title text NOT NULL,
  goal text NOT NULL DEFAULT '',
  ordinal integer NOT NULL DEFAULT 0,
  "startDate" date,
  "targetDate" date,
  "completedAt" timestamptz,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed')),
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "deletedAt" timestamptz
);
CREATE INDEX IF NOT EXISTS learning_stages_plan ON learning_stages("planId", ordinal);

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "learningPlanId" uuid REFERENCES learning_plans(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "learningStageId" uuid REFERENCES learning_stages(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS tasks_learning_plan ON tasks("learningPlanId") WHERE "learningPlanId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS tasks_learning_stage ON tasks("learningStageId") WHERE "learningStageId" IS NOT NULL;

ALTER TABLE task_series ADD COLUMN IF NOT EXISTS "learningPlanId" uuid REFERENCES learning_plans(id) ON DELETE SET NULL;
ALTER TABLE task_series ADD COLUMN IF NOT EXISTS "learningStageId" uuid REFERENCES learning_stages(id) ON DELETE SET NULL;

CREATE TABLE IF NOT EXISTS learning_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "planId" uuid NOT NULL REFERENCES learning_plans(id) ON DELETE RESTRICT,
  "stageId" uuid REFERENCES learning_stages(id) ON DELETE SET NULL,
  "taskId" uuid REFERENCES tasks(id) ON DELETE SET NULL,
  "focusSessionId" uuid,
  title text NOT NULL,
  "entryType" text NOT NULL DEFAULT 'both' CHECK ("entryType" IN ('evidence','reflection','both')),
  "studiedOn" date NOT NULL,
  "durationMinutes" integer CHECK ("durationMinutes" IS NULL OR ("durationMinutes" BETWEEN 1 AND 1440)),
  "evidenceText" text NOT NULL DEFAULT '',
  "evidenceUrl" text NOT NULL DEFAULT '',
  reflection text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "deletedAt" timestamptz
);
CREATE INDEX IF NOT EXISTS learning_entries_plan ON learning_entries("planId", "studiedOn" DESC);

CREATE TABLE IF NOT EXISTS learning_plan_uploads (
  "planId" uuid NOT NULL REFERENCES learning_plans(id) ON DELETE CASCADE,
  "attachmentId" uuid NOT NULL REFERENCES attachments(id),
  "linkedAt" timestamptz NOT NULL DEFAULT now(),
  ordinal integer NOT NULL,
  removed boolean NOT NULL DEFAULT false,
  PRIMARY KEY ("planId","attachmentId")
);
CREATE TABLE IF NOT EXISTS learning_plan_file_removals (
  "planId" uuid NOT NULL REFERENCES learning_plans(id) ON DELETE CASCADE,
  "attachmentId" uuid NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  "throughVersion" integer NOT NULL,
  PRIMARY KEY ("planId","attachmentId")
);
CREATE TABLE IF NOT EXISTS learning_entry_uploads (
  "entryId" uuid NOT NULL REFERENCES learning_entries(id) ON DELETE CASCADE,
  "attachmentId" uuid NOT NULL REFERENCES attachments(id),
  "linkedAt" timestamptz NOT NULL DEFAULT now(),
  ordinal integer NOT NULL,
  removed boolean NOT NULL DEFAULT false,
  PRIMARY KEY ("entryId","attachmentId")
);
CREATE TABLE IF NOT EXISTS learning_entry_file_removals (
  "entryId" uuid NOT NULL REFERENCES learning_entries(id) ON DELETE CASCADE,
  "attachmentId" uuid NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  "throughVersion" integer NOT NULL,
  PRIMARY KEY ("entryId","attachmentId")
);

CREATE OR REPLACE VIEW learning_plan_attachments AS
WITH links AS (
  SELECT lp.id AS "planId", a."attachmentId", a."conversationId", a."proposalId", a."linkedAt", a.ordinal, a.version
  FROM approved_file_links a JOIN learning_plans lp ON lp.id=a."targetId" WHERE a.kind='learningPlan'
  UNION ALL
  SELECT "planId", "attachmentId", NULL, NULL, "linkedAt", ordinal, 0 FROM learning_plan_uploads WHERE NOT removed
)
SELECT DISTINCT ON (l."planId", l."attachmentId")
  l."planId", l."attachmentId", l."conversationId", l."proposalId", l."linkedAt", l.ordinal
FROM links l LEFT JOIN learning_plan_file_removals m USING ("planId", "attachmentId")
WHERE m."throughVersion" IS NULL OR l.version > m."throughVersion"
ORDER BY l."planId", l."attachmentId", l."linkedAt", l."proposalId";

CREATE OR REPLACE VIEW learning_entry_attachments AS
WITH links AS (
  SELECT le.id AS "entryId", a."attachmentId", a."conversationId", a."proposalId", a."linkedAt", a.ordinal, a.version
  FROM approved_file_links a JOIN learning_entries le ON le.id=a."targetId" WHERE a.kind='learningEntry'
  UNION ALL
  SELECT "entryId", "attachmentId", NULL, NULL, "linkedAt", ordinal, 0 FROM learning_entry_uploads WHERE NOT removed
)
SELECT DISTINCT ON (l."entryId", l."attachmentId")
  l."entryId", l."attachmentId", l."conversationId", l."proposalId", l."linkedAt", l.ordinal
FROM links l LEFT JOIN learning_entry_file_removals m USING ("entryId", "attachmentId")
WHERE m."throughVersion" IS NULL OR l.version > m."throughVersion"
ORDER BY l."entryId", l."attachmentId", l."linkedAt", l."proposalId";

CREATE TABLE IF NOT EXISTS focus_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  mode text NOT NULL CHECK (mode IN ('pomodoro','stopwatch')),
  phase text NOT NULL DEFAULT 'focus' CHECK (phase IN ('focus','short_break','long_break')),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','paused','awaiting_next','completed','abandoned')),
  "planId" uuid REFERENCES learning_plans(id) ON DELETE SET NULL,
  "stageId" uuid REFERENCES learning_stages(id) ON DELETE SET NULL,
  "taskId" uuid REFERENCES tasks(id) ON DELETE SET NULL,
  label text NOT NULL DEFAULT '',
  "focusMinutes" integer NOT NULL DEFAULT 25 CHECK ("focusMinutes" BETWEEN 1 AND 180),
  "shortBreakMinutes" integer NOT NULL DEFAULT 5 CHECK ("shortBreakMinutes" BETWEEN 1 AND 60),
  "longBreakMinutes" integer NOT NULL DEFAULT 15 CHECK ("longBreakMinutes" BETWEEN 1 AND 90),
  "roundsPerCycle" integer NOT NULL DEFAULT 4 CHECK ("roundsPerCycle" BETWEEN 1 AND 12),
  "completedRounds" integer NOT NULL DEFAULT 0,
  "elapsedSeconds" integer NOT NULL DEFAULT 0,
  "phaseElapsedSeconds" integer NOT NULL DEFAULT 0,
  "startedAt" timestamptz NOT NULL DEFAULT now(),
  "phaseStartedAt" timestamptz NOT NULL DEFAULT now(),
  "resumedAt" timestamptz,
  "phaseEndsAt" timestamptz,
  "endedAt" timestamptz,
  "loggedEntryId" uuid REFERENCES learning_entries(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
-- Upgrades and restored backups retain the original lock for sessions that
-- already existed. Only new sessions default to the floating timer.
ALTER TABLE focus_sessions ADD COLUMN IF NOT EXISTS "focusMode" text NOT NULL DEFAULT 'strict'
  CHECK ("focusMode" IN ('relaxed','strict'));
ALTER TABLE focus_sessions ALTER COLUMN "focusMode" SET DEFAULT 'relaxed';
-- Snapshot project ownership at launch. Backfill only when adding the column,
-- so moving a task later does not move its old sessions on the next startup.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='focus_sessions'::regclass
    AND attname='projectId' AND NOT attisdropped) THEN
    ALTER TABLE focus_sessions ADD COLUMN "projectId" uuid REFERENCES projects(id) ON DELETE SET NULL;
    UPDATE focus_sessions f SET "projectId"=t."projectId" FROM tasks t
      WHERE t.id=f."taskId" AND t."projectId" IS NOT NULL;
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS focus_reviews (
  "sessionId" uuid PRIMARY KEY REFERENCES focus_sessions(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 500),
  "evidenceText" text NOT NULL DEFAULT '',
  "evidenceUrl" text NOT NULL DEFAULT '',
  reflection text NOT NULL DEFAULT '',
  "nextStep" text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS focus_review_uploads (
  "sessionId" uuid NOT NULL REFERENCES focus_reviews("sessionId") ON DELETE CASCADE,
  "attachmentId" uuid NOT NULL REFERENCES attachments(id),
  "linkedAt" timestamptz NOT NULL DEFAULT now(),
  ordinal integer NOT NULL,
  PRIMARY KEY ("sessionId","attachmentId")
);
CREATE INDEX IF NOT EXISTS focus_sessions_active ON focus_sessions(status) WHERE status IN ('running','paused','awaiting_next');
CREATE INDEX IF NOT EXISTS focus_sessions_recent ON focus_sessions("createdAt" DESC);

CREATE TABLE IF NOT EXISTS focus_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "sessionId" uuid NOT NULL REFERENCES focus_sessions(id) ON DELETE CASCADE,
  phase text NOT NULL CHECK (phase IN ('focus','short_break','long_break')),
  "scheduledAt" timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','void','missed','unknown','skipped')),
  "sentAt" timestamptz,
  "claimedAt" timestamptz,
  delayed boolean NOT NULL DEFAULT false,
  error text,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS due_focus_alerts ON focus_alerts("scheduledAt") WHERE status='pending';

-- Learning Phase 2: blockers/questions, spaced repetition cards + review logs/alerts, and learning resources.
CREATE TABLE IF NOT EXISTS learning_blockers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "planId" uuid NOT NULL REFERENCES learning_plans(id) ON DELETE RESTRICT,
  "stageId" uuid REFERENCES learning_stages(id) ON DELETE SET NULL,
  "mentorId" uuid REFERENCES people(id) ON DELETE SET NULL,
  title text NOT NULL,
  detail text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved')),
  resolution text NOT NULL DEFAULT '',
  "resolvedAt" timestamptz,
  "convertedCardId" uuid,
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "deletedAt" timestamptz
);
CREATE INDEX IF NOT EXISTS learning_blockers_plan ON learning_blockers("planId", status);

CREATE TABLE IF NOT EXISTS learning_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "planId" uuid NOT NULL REFERENCES learning_plans(id) ON DELETE RESTRICT,
  "stageId" uuid REFERENCES learning_stages(id) ON DELETE SET NULL,
  "sourceBlockerId" uuid REFERENCES learning_blockers(id) ON DELETE SET NULL,
  title text NOT NULL,
  "cardType" text NOT NULL DEFAULT 'concept' CHECK ("cardType" IN ('concept','feynman','mistake')),
  front text NOT NULL,
  back text NOT NULL,
  "scheduleMode" text NOT NULL DEFAULT 'sm2' CHECK ("scheduleMode" IN ('sm2','ebbinghaus')),
  "ebbinghausSteps" integer[] NOT NULL DEFAULT '{1,2,4,7,15,30}',
  "ebbinghausIndex" integer NOT NULL DEFAULT 0,
  "easeFactor" real NOT NULL DEFAULT 2.5,
  "intervalDays" integer NOT NULL DEFAULT 0,
  repetitions integer NOT NULL DEFAULT 0,
  lapses integer NOT NULL DEFAULT 0,
  "nextReviewDate" date NOT NULL DEFAULT CURRENT_DATE,
  "lastReviewedAt" timestamptz,
  suspended boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "deletedAt" timestamptz
);
CREATE INDEX IF NOT EXISTS learning_cards_due ON learning_cards("nextReviewDate") WHERE "deletedAt" IS NULL AND NOT suspended;
CREATE INDEX IF NOT EXISTS learning_cards_plan ON learning_cards("planId");

CREATE TABLE IF NOT EXISTS learning_card_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "cardId" uuid NOT NULL REFERENCES learning_cards(id) ON DELETE CASCADE,
  "planId" uuid NOT NULL REFERENCES learning_plans(id) ON DELETE CASCADE,
  rating text NOT NULL CHECK (rating IN ('again','hard','good','easy')),
  "reviewedOn" date NOT NULL,
  "intervalBefore" integer NOT NULL DEFAULT 0,
  "intervalAfter" integer NOT NULL DEFAULT 1,
  "reviewedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS learning_card_reviews_day ON learning_card_reviews("reviewedOn" DESC);

CREATE TABLE IF NOT EXISTS learning_card_uploads (
  "cardId" uuid NOT NULL REFERENCES learning_cards(id) ON DELETE CASCADE,
  "attachmentId" uuid NOT NULL REFERENCES attachments(id),
  "linkedAt" timestamptz NOT NULL DEFAULT now(),
  ordinal integer NOT NULL,
  removed boolean NOT NULL DEFAULT false,
  PRIMARY KEY ("cardId","attachmentId")
);
CREATE TABLE IF NOT EXISTS learning_card_file_removals (
  "cardId" uuid NOT NULL REFERENCES learning_cards(id) ON DELETE CASCADE,
  "attachmentId" uuid NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
  "throughVersion" integer NOT NULL,
  PRIMARY KEY ("cardId","attachmentId")
);

CREATE OR REPLACE VIEW learning_card_attachments AS
WITH links AS (
  SELECT lc.id AS "cardId", a."attachmentId", a."conversationId", a."proposalId", a."linkedAt", a.ordinal, a.version
  FROM approved_file_links a JOIN learning_cards lc ON lc.id=a."targetId" WHERE a.kind='learningCard'
  UNION ALL
  SELECT "cardId", "attachmentId", NULL, NULL, "linkedAt", ordinal, 0 FROM learning_card_uploads WHERE NOT removed
)
SELECT DISTINCT ON (l."cardId", l."attachmentId")
  l."cardId", l."attachmentId", l."conversationId", l."proposalId", l."linkedAt", l.ordinal
FROM links l LEFT JOIN learning_card_file_removals m USING ("cardId", "attachmentId")
WHERE m."throughVersion" IS NULL OR l.version > m."throughVersion"
ORDER BY l."cardId", l."attachmentId", l."linkedAt", l."proposalId";

CREATE TABLE IF NOT EXISTS learning_review_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  id uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  enabled boolean NOT NULL DEFAULT true,
  time text NOT NULL DEFAULT '20:00',
  version integer NOT NULL DEFAULT 1,
  "plannedOn" date
);
INSERT INTO learning_review_config(enabled, time) VALUES (true, '20:00') ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS learning_review_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "reviewDate" date NOT NULL UNIQUE,
  "scheduledAt" timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sending','sent','failed','void','missed','unknown','skipped')),
  "sentAt" timestamptz,
  "claimedAt" timestamptz,
  delayed boolean NOT NULL DEFAULT false,
  error text,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS due_learning_reviews ON learning_review_alerts("scheduledAt") WHERE status='pending';

CREATE TABLE IF NOT EXISTS learning_resources (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "planId" uuid NOT NULL REFERENCES learning_plans(id) ON DELETE RESTRICT,
  "stageId" uuid REFERENCES learning_stages(id) ON DELETE SET NULL,
  "recommenderId" uuid REFERENCES people(id) ON DELETE SET NULL,
  title text NOT NULL,
  "resourceType" text NOT NULL DEFAULT 'book' CHECK ("resourceType" IN ('book','course','video','article','paper','local')),
  url text NOT NULL DEFAULT '',
  unit text NOT NULL DEFAULT '页',
  "progressCurrent" integer NOT NULL DEFAULT 0 CHECK ("progressCurrent" >= 0),
  "progressTotal" integer CHECK ("progressTotal" IS NULL OR "progressTotal" > 0),
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_progress','completed')),
  notes text NOT NULL DEFAULT '',
  "completedAt" timestamptz,
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "deletedAt" timestamptz
);
CREATE INDEX IF NOT EXISTS learning_resources_plan ON learning_resources("planId", status);

-- Automations (forked from Codex scheduled automations: cron/heartbeat, RRULE, inbox triage, auto-archive).
CREATE TABLE IF NOT EXISTS automations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 120),
  prompt text NOT NULL CHECK (length(btrim(prompt)) BETWEEN 1 AND 8000),
  kind text NOT NULL DEFAULT 'cron' CHECK (kind IN ('cron','heartbeat')),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','paused')),
  rrule text NOT NULL,
  "actionMode" text NOT NULL DEFAULT 'readonly' CHECK ("actionMode" IN ('readonly','propose')),
  "dataScopes" text[] NOT NULL DEFAULT '{tasks,projects,learning}',
  "timeWindow" text NOT NULL DEFAULT 'today',
  "notificationPolicy" text NOT NULL DEFAULT 'on_findings' CHECK ("notificationPolicy" IN ('always','on_findings','on_error','silent')),
  "autoArchive" boolean NOT NULL DEFAULT false,
  "targetThreadId" uuid REFERENCES chat_threads(id) ON DELETE SET NULL,
  selection jsonb,
  "templateId" text,
  "nextRunAt" timestamptz,
  "lastRunAt" timestamptz,
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "deletedAt" timestamptz
);
CREATE INDEX IF NOT EXISTS due_automations ON automations("nextRunAt") WHERE status='active' AND "deletedAt" IS NULL;

CREATE TABLE IF NOT EXISTS automation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "automationId" uuid NOT NULL REFERENCES automations(id) ON DELETE CASCADE,
  "threadId" uuid REFERENCES chat_threads(id) ON DELETE SET NULL,
  "conversationId" uuid REFERENCES conversations(id) ON DELETE SET NULL,
  trigger text NOT NULL DEFAULT 'scheduled' CHECK (trigger IN ('scheduled','manual')),
  status text NOT NULL DEFAULT 'running' CHECK (status IN ('running','completed','needs_review','failed','archived')),
  "hasFindings" boolean NOT NULL DEFAULT true,
  "inboxTitle" text NOT NULL DEFAULT '',
  "inboxSummary" text NOT NULL DEFAULT '',
  report jsonb,
  "proposalCount" integer NOT NULL DEFAULT 0,
  error text,
  "readAt" timestamptz,
  "archivedAt" timestamptz,
  "archivedReason" text,
  "notifiedAt" timestamptz,
  "startedAt" timestamptz NOT NULL DEFAULT now(),
  "finishedAt" timestamptz,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS automation_runs_inbox ON automation_runs("createdAt" DESC);
CREATE INDEX IF NOT EXISTS automation_runs_automation ON automation_runs("automationId", "createdAt" DESC);

-- Meeting Assistant: controlled local audio metadata, explicit speaker labels (never auto-bound),
-- timestamped bilingual transcript segments, and 4-part structured summaries with proposal trace.
CREATE TABLE IF NOT EXISTS meetings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'recording' CHECK (status IN ('recording','paused','completed','cancelled')),
  language text NOT NULL DEFAULT 'zh-en' CHECK (language IN ('zh-en','zh','en')),
  "consentConfirmed" boolean NOT NULL DEFAULT false,
  "startedAt" timestamptz NOT NULL DEFAULT now(),
  "endedAt" timestamptz,
  "durationSeconds" integer NOT NULL DEFAULT 0 CHECK ("durationSeconds" >= 0),
  notes text NOT NULL DEFAULT '',
  summary jsonb,
  "threadId" uuid REFERENCES chat_threads(id) ON DELETE SET NULL,
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "deletedAt" timestamptz
);
CREATE INDEX IF NOT EXISTS meetings_recent ON meetings("startedAt" DESC) WHERE "deletedAt" IS NULL;

CREATE TABLE IF NOT EXISTS meeting_audios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "meetingId" uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  "storageKey" text NOT NULL UNIQUE,
  "originalName" text NOT NULL,
  "mimeType" text NOT NULL,
  "sizeBytes" bigint NOT NULL CHECK ("sizeBytes" > 0),
  "durationSeconds" integer NOT NULL DEFAULT 0 CHECK ("durationSeconds" >= 0),
  sha256 text NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE meeting_audios ADD COLUMN IF NOT EXISTS "captureId" uuid;
ALTER TABLE meeting_audios ADD COLUMN IF NOT EXISTS "offsetMs" integer NOT NULL DEFAULT 0 CHECK ("offsetMs" >= 0);
CREATE UNIQUE INDEX IF NOT EXISTS meeting_audios_capture ON meeting_audios ("meetingId","captureId") WHERE "captureId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS meeting_audios_meeting ON meeting_audios("meetingId", "createdAt" ASC);

CREATE TABLE IF NOT EXISTS meeting_speakers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "meetingId" uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  label text NOT NULL CHECK (length(btrim(label)) BETWEEN 1 AND 40),
  "displayName" text NOT NULL CHECK (length(btrim("displayName")) BETWEEN 1 AND 60),
  "personId" uuid REFERENCES people(id) ON DELETE SET NULL,
  ordinal integer NOT NULL DEFAULT 0,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  UNIQUE ("meetingId", label)
);
CREATE INDEX IF NOT EXISTS meeting_speakers_meeting ON meeting_speakers("meetingId", ordinal);

CREATE TABLE IF NOT EXISTS meeting_segments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "meetingId" uuid NOT NULL REFERENCES meetings(id) ON DELETE CASCADE,
  "speakerId" uuid NOT NULL REFERENCES meeting_speakers(id) ON DELETE RESTRICT,
  "startMs" integer NOT NULL CHECK ("startMs" >= 0),
  "endMs" integer NOT NULL CHECK ("endMs" >= "startMs"),
  text text NOT NULL CHECK (length(btrim(text)) BETWEEN 1 AND 4000),
  "originalText" text NOT NULL,
  language text NOT NULL DEFAULT 'zh-en',
  source text NOT NULL DEFAULT 'live' CHECK (source IN ('live','import','manual','asr')),
  edited boolean NOT NULL DEFAULT false,
  ordinal integer NOT NULL DEFAULT 0,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS meeting_segments_meeting ON meeting_segments("meetingId", "startMs" ASC, ordinal ASC);

-- Dedicated task workspace: tags, time estimate, subtasks, journal notes, links, and people.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}';
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "estimateMinutes" integer CHECK ("estimateMinutes" IS NULL OR "estimateMinutes" BETWEEN 1 AND 10080);

CREATE TABLE IF NOT EXISTS task_subtasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "taskId" uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 300),
  done boolean NOT NULL DEFAULT false,
  ordinal integer NOT NULL DEFAULT 0,
  "completedAt" timestamptz,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE task_subtasks ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS task_subtasks_by_task ON task_subtasks ("taskId", ordinal, "createdAt");

CREATE TABLE IF NOT EXISTS task_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "taskId" uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind text NOT NULL DEFAULT 'note' CHECK (kind IN ('note','progress','decision','blocker','review')),
  content text NOT NULL CHECK (length(btrim(content)) BETWEEN 1 AND 8000),
  pinned boolean NOT NULL DEFAULT false,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE task_notes ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
CREATE INDEX IF NOT EXISTS task_notes_by_task ON task_notes ("taskId", pinned DESC, "createdAt" DESC);

CREATE TABLE IF NOT EXISTS task_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "taskId" uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 200),
  url text NOT NULL CHECK (length(btrim(url)) BETWEEN 1 AND 2048),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS task_links_by_task ON task_links ("taskId", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS task_people (
  "taskId" uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  "personId" uuid NOT NULL REFERENCES people(id) ON DELETE CASCADE,
  role text NOT NULL DEFAULT '' CHECK (length(role) <= 60),
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("taskId", "personId")
);
CREATE INDEX IF NOT EXISTS task_people_by_person ON task_people ("personId");

-- MCP (Model Context Protocol) server config, external server registry, and audit log.
CREATE TABLE IF NOT EXISTS mcp_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT true,
  "writeMode" text NOT NULL DEFAULT 'proposal' CHECK ("writeMode" IN ('readonly','proposal','direct')),
  scopes jsonb NOT NULL DEFAULT '{"tasks":true,"projects":true,"memories":true,"learning":true,"people":true,"peoplePrivate":false}'::jsonb,
  token text NOT NULL,
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
INSERT INTO mcp_config (singleton, token)
VALUES (true, replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''))
ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS mcp_servers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  transport text NOT NULL CHECK (transport IN ('stdio','http')),
  command text NOT NULL DEFAULT '' CHECK (length(command) <= 500),
  args jsonb NOT NULL DEFAULT '[]'::jsonb,
  url text NOT NULL DEFAULT '' CHECK (length(url) <= 2048),
  headers jsonb NOT NULL DEFAULT '{}'::jsonb,
  "envKeys" text[] NOT NULL DEFAULT '{}',
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  enabled boolean NOT NULL DEFAULT false,
  "lastCheckedAt" timestamptz,
  "lastStatus" text CHECK ("lastStatus" IS NULL OR "lastStatus" IN ('online','error')),
  "lastError" text,
  "discoveredTools" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS mcp_audit_logs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  transport text NOT NULL CHECK (transport IN ('stdio','http','playground')),
  "clientName" text NOT NULL DEFAULT '',
  method text NOT NULL,
  "toolName" text,
  "argsSummary" text NOT NULL DEFAULT '',
  status text NOT NULL CHECK (status IN ('ok','denied','error')),
  detail text NOT NULL DEFAULT '',
  "durationMs" integer NOT NULL DEFAULT 0,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS mcp_audit_recent ON mcp_audit_logs ("createdAt" DESC, id DESC);

-- Attachments on task progress/journal notes (images, videos, text, docs, folders).
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'task_notes'::regclass AND conname = 'task_notes_content_check'
  ) THEN
    ALTER TABLE task_notes DROP CONSTRAINT task_notes_content_check;
  END IF;
END $$;
ALTER TABLE task_notes ADD CONSTRAINT task_notes_content_check CHECK (length(content) <= 8000);

CREATE TABLE IF NOT EXISTS task_note_attachments (
  "noteId" uuid NOT NULL REFERENCES task_notes(id) ON DELETE CASCADE,
  "attachmentId" uuid NOT NULL REFERENCES attachments(id),
  ordinal integer NOT NULL,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("noteId", "attachmentId")
);
CREATE INDEX IF NOT EXISTS task_note_attachments_by_note ON task_note_attachments ("noteId", ordinal);

-- Chinese statutory holidays & makeup workdays config + user overrides.
CREATE TABLE IF NOT EXISTS holiday_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT true,
  version integer NOT NULL DEFAULT 1,
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE holiday_config ADD COLUMN IF NOT EXISTS "builtinRelease" text NOT NULL DEFAULT '';
INSERT INTO holiday_config (singleton, enabled) VALUES (true, true) ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS holiday_overrides (
  date date PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('holiday', 'makeup', 'normal')),
  name text NOT NULL DEFAULT '' CHECK (length(name) <= 40),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE automations ADD COLUMN IF NOT EXISTS "respectHolidays" boolean NOT NULL DEFAULT false;

-- Receipt undo traceability (never mutate or delete original audit snapshots).
ALTER TABLE receipts ADD COLUMN IF NOT EXISTS "revertedReceiptId" uuid REFERENCES receipts(id) ON DELETE SET NULL;
ALTER TABLE receipts ADD COLUMN IF NOT EXISTS "revertedBy" uuid REFERENCES receipts(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS receipts_reverted_by ON receipts ("revertedBy") WHERE "revertedBy" IS NOT NULL;

-- Automated local backups, pre-restore snapshots, and backup run logs.
CREATE TABLE IF NOT EXISTS backup_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT true,
  schedule text NOT NULL DEFAULT 'daily' CHECK (schedule IN ('daily', 'weekly')),
  hour integer NOT NULL DEFAULT 3 CHECK (hour BETWEEN 0 AND 23),
  weekday integer NOT NULL DEFAULT 0 CHECK (weekday BETWEEN 0 AND 6),
  "keepCount" integer NOT NULL DEFAULT 14 CHECK ("keepCount" BETWEEN 1 AND 90),
  directory text NOT NULL DEFAULT '',
  "includeAudio" boolean NOT NULL DEFAULT true,
  "lastBackupAt" timestamptz,
  "lastStatus" text CHECK ("lastStatus" IS NULL OR "lastStatus" IN ('completed', 'failed')),
  "lastError" text,
  version integer NOT NULL DEFAULT 1,
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
INSERT INTO backup_config (singleton) VALUES (true) ON CONFLICT (singleton) DO NOTHING;

CREATE TABLE IF NOT EXISTS backup_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trigger text NOT NULL CHECK (trigger IN ('manual', 'scheduled', 'pre_restore', 'restore')),
  status text NOT NULL CHECK (status IN ('running', 'completed', 'failed')),
  filename text NOT NULL DEFAULT '',
  directory text NOT NULL DEFAULT '',
  "sizeBytes" bigint NOT NULL DEFAULT 0,
  sha256 text NOT NULL DEFAULT '',
  summary jsonb,
  error text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "finishedAt" timestamptz
);
CREATE INDEX IF NOT EXISTS backup_runs_recent ON backup_runs ("createdAt" DESC, id DESC);

-- Real-time Voice Conversation channel flag & persisted preferences.
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS channel text NOT NULL DEFAULT 'text'
  CHECK (channel IN ('text', 'voice'));

CREATE TABLE IF NOT EXISTS voice_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  "sttEngine" text NOT NULL DEFAULT 'browser' CHECK ("sttEngine" IN ('browser', 'macos')),
  "ttsEngine" text NOT NULL DEFAULT 'macos' CHECK ("ttsEngine" IN ('macos', 'browser', 'off')),
  language text NOT NULL DEFAULT 'zh-CN' CHECK (language IN ('zh-CN', 'en-US')),
  mode text NOT NULL DEFAULT 'handsfree' CHECK (mode IN ('handsfree', 'ptt')),
  "silenceMs" integer NOT NULL DEFAULT 1400 CHECK ("silenceMs" BETWEEN 600 AND 4000),
  "ttsVoice" text NOT NULL DEFAULT 'Tingting' CHECK (length(btrim("ttsVoice")) BETWEEN 1 AND 80),
  "ttsRate" integer NOT NULL DEFAULT 195 CHECK ("ttsRate" BETWEEN 120 AND 300),
  "bargeIn" boolean NOT NULL DEFAULT true,
  "voiceApproveLowRisk" boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
INSERT INTO voice_config (singleton) VALUES (true) ON CONFLICT (singleton) DO NOTHING;

-- Machine drafts live with the recording. Keep the edited transcript, its
-- source audio and markings distinct so that reprocessing is reversible.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS venue text NOT NULL DEFAULT '';
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS markers jsonb NOT NULL DEFAULT '[]';
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS "speechOptions" jsonb NOT NULL DEFAULT '{}';
ALTER TABLE meeting_segments ADD COLUMN IF NOT EXISTS "audioId" uuid REFERENCES meeting_audios(id) ON DELETE SET NULL;
ALTER TABLE meeting_segments ADD COLUMN IF NOT EXISTS "alternativeText" text NOT NULL DEFAULT '';
ALTER TABLE meeting_segments ADD COLUMN IF NOT EXISTS "inputChannel" text CHECK ("inputChannel" IN ('mic','system'));
ALTER TABLE meeting_audios ADD COLUMN IF NOT EXISTS "separateInputs" boolean NOT NULL DEFAULT false;
ALTER TABLE meeting_segments ADD COLUMN IF NOT EXISTS "reviewReason" text NOT NULL DEFAULT '';
ALTER TABLE meeting_audios ADD COLUMN IF NOT EXISTS transcription jsonb;
ALTER TABLE meeting_audios ADD COLUMN IF NOT EXISTS "removedSpans" jsonb NOT NULL DEFAULT '[]';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='meetings'::regclass AND conname='meetings_spoken_language') THEN
    ALTER TABLE meetings DROP CONSTRAINT IF EXISTS meetings_language_check;
    ALTER TABLE meetings ADD CONSTRAINT meetings_spoken_language CHECK(language IN ('zh-en','zh','en','yue','ja','ko'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='voice_config'::regclass AND conname='voice_config_recognizer') THEN
    ALTER TABLE voice_config DROP CONSTRAINT IF EXISTS "voice_config_sttEngine_check";
    ALTER TABLE voice_config ADD CONSTRAINT voice_config_recognizer CHECK("sttEngine" IN ('browser','macos','local'));
  END IF;
END $$;

-- Link meetings initiated from or related to a specific task.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS "taskId" uuid REFERENCES tasks(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS meetings_by_task ON meetings("taskId", "startedAt" DESC) WHERE "deletedAt" IS NULL;

-- Meetings may also be initiated directly from a project.  A task link and a
-- project link can coexist when the meeting belongs to a task inside a project.
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS "projectId" uuid REFERENCES projects(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS meetings_by_project ON meetings("projectId", "startedAt" DESC) WHERE "deletedAt" IS NULL;

-- Project categories (user-managed hierarchical taxonomy) & optional project startDate for Gantt/timeline views.
CREATE TABLE IF NOT EXISTS project_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  color text NOT NULL DEFAULT '#6e60ea',
  "parentId" uuid REFERENCES project_categories(id) ON DELETE SET NULL,
  ordinal integer NOT NULL DEFAULT 0,
  archived boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE project_categories ADD COLUMN IF NOT EXISTS "parentId" uuid REFERENCES project_categories(id) ON DELETE SET NULL;
DROP INDEX IF EXISTS project_categories_name_key;
CREATE UNIQUE INDEX IF NOT EXISTS project_categories_sibling_name_key
  ON project_categories (COALESCE("parentId", '00000000-0000-0000-0000-000000000000'::uuid), lower(btrim(name)));
CREATE INDEX IF NOT EXISTS project_categories_by_parent ON project_categories("parentId", ordinal);
ALTER TABLE projects ADD COLUMN IF NOT EXISTS "categoryId" uuid REFERENCES project_categories(id) ON DELETE SET NULL;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS "startDate" date;
CREATE INDEX IF NOT EXISTS projects_by_category ON projects("categoryId") WHERE "deletedAt" IS NULL;

-- SoulStack Data Studio (multi-engine DataGrip-style database workbench).
CREATE TABLE IF NOT EXISTS db_connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  engine text NOT NULL CHECK (engine IN ('postgres', 'mysql', 'mssql', 'sqlite')),
  environment text NOT NULL DEFAULT 'local' CHECK (environment IN ('local', 'dev', 'staging', 'prod')),
  "groupName" text NOT NULL DEFAULT '' CHECK (length("groupName") <= 60),
  "projectId" uuid REFERENCES projects(id) ON DELETE SET NULL,
  host text NOT NULL DEFAULT '' CHECK (length(host) <= 500),
  port integer CHECK (port IS NULL OR port BETWEEN 1 AND 65535),
  "databaseName" text NOT NULL DEFAULT '' CHECK (length("databaseName") <= 200),
  "schemaName" text NOT NULL DEFAULT '' CHECK (length("schemaName") <= 200),
  username text NOT NULL DEFAULT '' CHECK (length(username) <= 200),
  "filePath" text NOT NULL DEFAULT '' CHECK (length("filePath") <= 1024),
  "sslMode" text NOT NULL DEFAULT 'disable' CHECK ("sslMode" IN ('disable', 'prefer', 'require', 'verify-full')),
  "readOnly" boolean NOT NULL DEFAULT true,
  "isBuiltin" boolean NOT NULL DEFAULT false,
  "queryTimeoutMs" integer NOT NULL DEFAULT 15000 CHECK ("queryTimeoutMs" BETWEEN 1000 AND 120000),
  "maxRows" integer NOT NULL DEFAULT 500 CHECK ("maxRows" BETWEEN 10 AND 5000),
  options jsonb NOT NULL DEFAULT '{}'::jsonb,
  "secretCiphertext" text,
  "lastTestedAt" timestamptz,
  "lastTestStatus" text CHECK ("lastTestStatus" IS NULL OR "lastTestStatus" IN ('ok', 'error')),
  "lastServerVersion" text,
  "lastError" text,
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(),
  "deletedAt" timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS db_connections_builtin_uniq
  ON db_connections ("isBuiltin") WHERE "isBuiltin" = true AND "deletedAt" IS NULL;
CREATE INDEX IF NOT EXISTS db_connections_live ON db_connections ("createdAt" ASC) WHERE "deletedAt" IS NULL;

CREATE TABLE IF NOT EXISTS db_console_tabs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "connectionId" uuid REFERENCES db_connections(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  "activeDatabase" text NOT NULL DEFAULT '' CHECK (length("activeDatabase") <= 200),
  "activeSchema" text NOT NULL DEFAULT '' CHECK (length("activeSchema") <= 200),
  content text NOT NULL DEFAULT '' CHECK (length(content) <= 500000),
  ordinal integer NOT NULL DEFAULT 0,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS db_console_tabs_order ON db_console_tabs (ordinal ASC, "createdAt" ASC);

CREATE TABLE IF NOT EXISTS db_saved_queries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 120),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 1000),
  sql text NOT NULL CHECK (length(btrim(sql)) BETWEEN 1 AND 200000),
  engine text CHECK (engine IS NULL OR engine IN ('postgres', 'mysql', 'mssql', 'sqlite')),
  "connectionId" uuid REFERENCES db_connections(id) ON DELETE SET NULL,
  "projectId" uuid REFERENCES projects(id) ON DELETE SET NULL,
  tags text[] NOT NULL DEFAULT '{}',
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS db_saved_queries_updated ON db_saved_queries ("updatedAt" DESC);

CREATE TABLE IF NOT EXISTS db_query_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "connectionId" uuid REFERENCES db_connections(id) ON DELETE SET NULL,
  "connectionName" text NOT NULL DEFAULT '',
  engine text NOT NULL DEFAULT '' CHECK (engine IN ('', 'postgres', 'mysql', 'mssql', 'sqlite')),
  environment text NOT NULL DEFAULT 'local' CHECK (environment IN ('local', 'dev', 'staging', 'prod')),
  "activeDatabase" text NOT NULL DEFAULT '',
  "activeSchema" text NOT NULL DEFAULT '',
  sql text NOT NULL,
  source text NOT NULL DEFAULT 'console' CHECK (source IN ('console', 'grid_edit', 'import', 'explain', 'export')),
  "riskLevel" text NOT NULL DEFAULT 'READ' CHECK ("riskLevel" IN ('READ', 'WRITE_SAFE', 'WRITE_RISKY')),
  status text NOT NULL CHECK (status IN ('ok', 'error', 'cancelled', 'blocked')),
  "durationMs" integer NOT NULL DEFAULT 0,
  "rowCount" integer,
  "affectedRows" integer,
  "errorMessage" text,
  "executedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS db_query_history_time ON db_query_history ("executedAt" DESC);
CREATE INDEX IF NOT EXISTS db_query_history_conn ON db_query_history ("connectionId", "executedAt" DESC);

-- Industry Extension Modules (opt-in installed modules registry).
CREATE TABLE IF NOT EXISTS installed_modules (
  "moduleId" text PRIMARY KEY CHECK (length(btrim("moduleId")) BETWEEN 1 AND 64),
  pinned boolean NOT NULL DEFAULT true,
  "installedAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

-- Declarative custom extensions created via chat or Extension Center.
CREATE TABLE IF NOT EXISTS custom_extensions (
  id text PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9-]{1,40}$'),
  uid uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 60),
  "shortName" text NOT NULL CHECK (length(btrim("shortName")) BETWEEN 1 AND 20),
  industry text NOT NULL CHECK (length(btrim(industry)) BETWEEN 1 AND 40),
  icon text NOT NULL DEFAULT 'Blocks',
  summary text NOT NULL DEFAULT '',
  highlights jsonb NOT NULL DEFAULT '[]'::jsonb,
  tags jsonb NOT NULL DEFAULT '[]'::jsonb,
  schema jsonb NOT NULL DEFAULT '{"fields":[],"defaultView":"table","groupByField":null}'::jsonb,
  "createdBy" text NOT NULL DEFAULT 'chat',
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS custom_extension_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "extensionId" text NOT NULL REFERENCES custom_extensions(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(btrim(title)) BETWEEN 1 AND 240),
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  version integer NOT NULL DEFAULT 1,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_custom_ext_items_ext ON custom_extension_items ("extensionId", "createdAt" DESC);

-- Each local workspace owns a separate set of native yt-dlp and gallery-dl indexes.
CREATE TABLE IF NOT EXISTS media_archive (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid()
);
CREATE TABLE IF NOT EXISTS media_downloads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ordinal bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  "specEnc" text NOT NULL,
  "cursorEnc" text,
  origin text NOT NULL,
  label text NOT NULL,
  mode text NOT NULL CHECK (mode IN ('video','gallery')),
  live boolean NOT NULL DEFAULT false,
  archive boolean NOT NULL DEFAULT true,
  browser text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'queued' CHECK (status IN
    ('queued','running','completed','failed','cancelled','interrupted')),
  stats jsonb NOT NULL DEFAULT '{}',
  error text NOT NULL DEFAULT '',
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "startedAt" timestamptz,
  "finishedAt" timestamptz
);
CREATE INDEX IF NOT EXISTS media_queue ON media_downloads(status, ordinal);

-- The encoder stores local paths, options and verification reports only.
-- Originals and MP4 outputs remain in the user's filesystem.
CREATE TABLE IF NOT EXISTS video_encodings (
  id uuid PRIMARY KEY,
  ordinal bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  input text NOT NULL, "outputRoot" text NOT NULL, output text NOT NULL,
  options jsonb NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN
    ('queued','running','done','partial','failed','cancelled','interrupted')),
  total integer NOT NULL DEFAULT 0,
  processed integer NOT NULL DEFAULT 0,
  succeeded integer NOT NULL DEFAULT 0,
  failed integer NOT NULL DEFAULT 0,
  error text NOT NULL DEFAULT '',
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "finishedAt" timestamptz
);
CREATE TABLE IF NOT EXISTS video_encoding_reports (
  "jobId" uuid NOT NULL REFERENCES video_encodings(id) ON DELETE CASCADE,
  ordinal integer NOT NULL, report jsonb NOT NULL,
  PRIMARY KEY ("jobId",ordinal)
);

-- GitHub Star Classification & Knowledge Management extension tables.
CREATE TABLE IF NOT EXISTS github_stars_config (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  username text NOT NULL DEFAULT '',
  "tokenEnc" text,
  "lastSyncedAt" timestamptz,
  "lastSyncCount" integer NOT NULL DEFAULT 0,
  "rateLimitRemaining" integer,
  "rateLimitResetAt" timestamptz,
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
INSERT INTO github_stars_config(singleton) VALUES (true) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS github_star_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 50),
  color text NOT NULL DEFAULT '#6653df',
  description text NOT NULL DEFAULT '',
  ordinal integer NOT NULL DEFAULT 0,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS unique_github_star_category_name ON github_star_categories (lower(btrim(name)));

CREATE TABLE IF NOT EXISTS github_star_repos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "githubId" bigint UNIQUE,
  "fullName" text NOT NULL UNIQUE CHECK (length(btrim("fullName")) BETWEEN 3 AND 200),
  owner text NOT NULL DEFAULT '',
  name text NOT NULL DEFAULT '',
  "htmlUrl" text NOT NULL DEFAULT '',
  homepage text NOT NULL DEFAULT '',
  description text NOT NULL DEFAULT '',
  "zhSummary" text NOT NULL DEFAULT '',
  language text NOT NULL DEFAULT '',
  "stargazersCount" integer NOT NULL DEFAULT 0,
  "forksCount" integer NOT NULL DEFAULT 0,
  "openIssuesCount" integer NOT NULL DEFAULT 0,
  license text NOT NULL DEFAULT '',
  archived boolean NOT NULL DEFAULT false,
  "isPrivate" boolean NOT NULL DEFAULT false,
  topics jsonb NOT NULL DEFAULT '[]'::jsonb,
  "customTags" jsonb NOT NULL DEFAULT '[]'::jsonb,
  "categoryId" uuid REFERENCES github_star_categories(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'explore' CHECK (status IN ('explore', 'trying', 'active', 'archived')),
  rating integer CHECK (rating IS NULL OR rating BETWEEN 1 AND 5),
  notes text NOT NULL DEFAULT '',
  "starredAt" timestamptz,
  "pushedAt" timestamptz,
  "readmeExcerpt" text NOT NULL DEFAULT '',
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_gh_stars_name_ci ON github_star_repos (lower("fullName"));
CREATE INDEX IF NOT EXISTS idx_gh_stars_cat ON github_star_repos ("categoryId");
CREATE INDEX IF NOT EXISTS idx_gh_stars_lang ON github_star_repos (language);
CREATE INDEX IF NOT EXISTS idx_gh_stars_status ON github_star_repos (status);
CREATE INDEX IF NOT EXISTS idx_gh_stars_count ON github_star_repos ("stargazersCount" DESC);

-- Memory 2.0: Always-on Core Persona (pinned), semantic category, and conflict dismissal audit.
ALTER TABLE memories ADD COLUMN IF NOT EXISTS pinned boolean NOT NULL DEFAULT false;
ALTER TABLE memories ADD COLUMN IF NOT EXISTS category text NOT NULL DEFAULT 'preference'
  CHECK (category IN ('persona', 'preference', 'habit', 'context', 'constraint'));
CREATE INDEX IF NOT EXISTS idx_memories_pinned ON memories (pinned) WHERE "deletedAt" IS NULL AND status = 'confirmed';

CREATE TABLE IF NOT EXISTS memory_conflict_dismissals (
  "pairKey" text PRIMARY KEY,
  "aId" uuid NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  "bId" uuid NOT NULL REFERENCES memories(id) ON DELETE CASCADE,
  "aVersion" integer NOT NULL,
  "bVersion" integer NOT NULL,
  "dismissedAt" timestamptz NOT NULL DEFAULT now()
);

-- Local read-only knowledge/workspace directories mounted into Agent CLI chat sessions.
CREATE TABLE IF NOT EXISTS workspace_dirs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  path text NOT NULL UNIQUE CHECK (length(btrim(path)) BETWEEN 1 AND 1000),
  label text NOT NULL DEFAULT '' CHECK (length(label) <= 80),
  "isDefault" boolean NOT NULL DEFAULT true,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workspace_dirs_order ON workspace_dirs ("isDefault" DESC, "createdAt" ASC);

CREATE TABLE IF NOT EXISTS workspace_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  seeded boolean NOT NULL DEFAULT false
);
INSERT INTO workspace_settings(singleton, seeded) VALUES (true, false) ON CONFLICT DO NOTHING;

ALTER TABLE chat_threads ADD COLUMN IF NOT EXISTS "workspaceDirIds" uuid[];

-- Multi-channel notification hub: bound accounts/channels, scenario routing, quiet hours & delivery logs.
CREATE TABLE IF NOT EXISTS notification_channels (
  id text PRIMARY KEY CHECK (length(btrim(id)) BETWEEN 1 AND 80),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 80),
  provider text NOT NULL CHECK (provider IN (
    'macos', 'wechat_push', 'wecom_webhook', 'wecom_app',
    'feishu_webhook', 'feishu_app', 'dingtalk_webhook',
    'email_smtp', 'bark', 'telegram', 'slack_discord', 'custom_webhook'
  )),
  enabled boolean NOT NULL DEFAULT true,
  "isBuiltin" boolean NOT NULL DEFAULT false,
  "accountLabel" text NOT NULL DEFAULT '' CHECK (length("accountLabel") <= 160),
  "personaTag" text NOT NULL DEFAULT '' CHECK (length("personaTag") <= 60),
  "personId" uuid REFERENCES people(id) ON DELETE SET NULL,
  "bypassQuietHours" boolean NOT NULL DEFAULT false,
  config jsonb NOT NULL DEFAULT '{}'::jsonb,
  "lastTestAt" timestamptz,
  "lastTestStatus" text CHECK ("lastTestStatus" IS NULL OR "lastTestStatus" IN ('ok', 'error')),
  "lastTestError" text,
  ordinal integer NOT NULL DEFAULT 0,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notification_channels_order ON notification_channels ("isBuiltin" DESC, ordinal ASC, "createdAt" ASC);

INSERT INTO notification_channels(id, name, provider, enabled, "isBuiltin", "accountLabel", "personaTag", ordinal, config)
VALUES ('macos-native', 'macOS 本机通知', 'macos', true, true, '本机 macOS 通知中心', '本人 · 桌面端', 0, '{}'::jsonb)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS notification_routes (
  scenario text PRIMARY KEY CHECK (scenario IN ('task', 'birthday', 'focus', 'learning_review', 'automation')),
  enabled boolean NOT NULL DEFAULT true,
  "channelIds" text[] NOT NULL DEFAULT ARRAY['macos-native']::text[],
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);

INSERT INTO notification_routes(scenario, enabled, "channelIds")
VALUES
  ('task', true, ARRAY['macos-native']::text[]),
  ('birthday', true, ARRAY['macos-native']::text[]),
  ('focus', true, ARRAY['macos-native']::text[]),
  ('learning_review', true, ARRAY['macos-native']::text[]),
  ('automation', true, ARRAY['macos-native']::text[])
ON CONFLICT (scenario) DO NOTHING;

CREATE TABLE IF NOT EXISTS notification_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  "quietHoursEnabled" boolean NOT NULL DEFAULT false,
  "quietStart" text NOT NULL DEFAULT '22:30' CHECK ("quietStart" ~ '^[0-2][0-9]:[0-5][0-9]$'),
  "quietEnd" text NOT NULL DEFAULT '08:00' CHECK ("quietEnd" ~ '^[0-2][0-9]:[0-5][0-9]$'),
  "updatedAt" timestamptz NOT NULL DEFAULT now()
);
INSERT INTO notification_settings(singleton) VALUES (true) ON CONFLICT DO NOTHING;

CREATE TABLE IF NOT EXISTS notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "eventId" text NOT NULL DEFAULT '',
  scenario text NOT NULL DEFAULT 'manual',
  "channelId" text REFERENCES notification_channels(id) ON DELETE SET NULL,
  "channelName" text NOT NULL DEFAULT '',
  provider text NOT NULL DEFAULT '',
  title text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  status text NOT NULL CHECK (status IN ('sent', 'failed', 'unknown', 'skipped_quiet')),
  error text,
  "latencyMs" integer NOT NULL DEFAULT 0,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS notification_deliveries_time ON notification_deliveries ("createdAt" DESC);
CREATE INDEX IF NOT EXISTS notification_deliveries_channel ON notification_deliveries ("channelId", "createdAt" DESC);

ALTER TABLE automations ADD COLUMN IF NOT EXISTS "channelIds" text[];
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "notifyChannelIds" text[];

-- A client can recover a committed manual write after losing its response.
ALTER TABLE receipts ADD COLUMN IF NOT EXISTS "requestId" uuid;
ALTER TABLE receipts ADD COLUMN IF NOT EXISTS "requestDigest" text;
CREATE UNIQUE INDEX IF NOT EXISTS receipt_request_id ON receipts ("requestId") WHERE "requestId" IS NOT NULL;

-- An occurrence can differ from its series. Undo must restore the actual template.
ALTER TABLE receipts ADD COLUMN IF NOT EXISTS "seriesBefore" jsonb;

-- Older installations did not distinguish silence from successful delivery.
DO $$
DECLARE
  queue text;
  constraint_name text;
BEGIN
  FOREACH queue IN ARRAY ARRAY['reminders','birthday_reminders','focus_alerts','learning_review_alerts'] LOOP
    constraint_name := queue || '_status_check';
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid=queue::regclass AND conname=constraint_name
                 AND pg_get_constraintdef(oid) NOT LIKE '%skipped%') THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', queue, constraint_name);
      EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK (status IN
        (''pending'',''sending'',''sent'',''failed'',''missed'',''unknown'',''skipped''%s))',
        queue, constraint_name, CASE WHEN queue='birthday_reminders' THEN '' ELSE ',''void''' END);
    END IF;
  END LOOP;
END $$;

CREATE INDEX IF NOT EXISTS proposals_pending_deps ON proposals ("dependsOn")
  WHERE "dependsOn" IS NOT NULL AND status IN ('pending','waiting');
CREATE INDEX IF NOT EXISTS proposals_by_conversation ON proposals ("conversationId", status);
CREATE INDEX IF NOT EXISTS runs_needing_review ON automation_runs ("conversationId") WHERE status='needs_review';
UPDATE automation_runs r
 SET status=CASE WHEN "archivedAt" IS NULL THEN 'completed' ELSE 'archived' END
 WHERE status='needs_review' AND NOT EXISTS (
   SELECT 1 FROM proposals p WHERE p."conversationId"=r."conversationId" AND p.status IN ('pending','waiting')
 );

-- Report status transitions independently of subsequent edits or restores.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS "completedAt" timestamptz;
ALTER TABLE milestones ADD COLUMN IF NOT EXISTS "completedAt" timestamptz;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "cancelledAt" timestamptz;
CREATE INDEX IF NOT EXISTS receipts_record_time ON receipts(kind,"targetId","createdAt" DESC);
-- Only infer progress on upgrade. Later explicit resets must survive every restart.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid='tasks'::regclass AND attname='inProgress' AND NOT attisdropped) THEN
    ALTER TABLE tasks ADD COLUMN "inProgress" boolean NOT NULL DEFAULT false;
    UPDATE tasks t SET "inProgress"=true WHERE t.status='active' AND (
      EXISTS (SELECT FROM task_subtasks s WHERE s."taskId"=t.id AND s.done)
      OR EXISTS (SELECT FROM focus_sessions f WHERE f."taskId"=t.id AND f.status='completed' AND f."elapsedSeconds">0)
    );
  END IF;
END $$;
-- Earlier versions only inferred progress on the initial inProgress upgrade.
-- Reconcile sessions logged since then once. Never undo a later manual reset.
CREATE TABLE IF NOT EXISTS task_progress_migrations (version integer PRIMARY KEY);
DO $$
BEGIN
  INSERT INTO task_progress_migrations VALUES (1) ON CONFLICT DO NOTHING;
  IF FOUND THEN
    WITH focused AS (
      SELECT "taskId", max("createdAt") AS started
      FROM focus_sessions
      WHERE "taskId" IS NOT NULL AND status='completed' AND "elapsedSeconds">0
      GROUP BY "taskId"
    )
    UPDATE tasks t SET "inProgress"=true,version=t.version+1,"updatedAt"=now()
    FROM focused f
    WHERE t.id=f."taskId" AND t.status='active' AND t."deletedAt" IS NULL AND NOT t."inProgress"
      AND NOT EXISTS (
        SELECT FROM receipts r WHERE r.kind='task' AND r."targetId"=t.id AND r."createdAt">=f.started
          AND r.after->>'inProgress'='false'
          AND (r.before->>'inProgress'='true' OR r.before->>'status' IN ('completed','cancelled'))
      );
  END IF;
END $$;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "delayAtCompletion" integer CHECK ("delayAtCompletion" >= 0);
-- Dates can be edited after completion. Recover missing snapshots from the
-- completion receipt and leave already recorded completion history untouched.
UPDATE tasks t SET "delayAtCompletion"=COALESCE((
  SELECT GREATEST(0, (t."completedAt" AT TIME ZONE 'Asia/Shanghai')::date -
    LEAST((r.after->>'planDate')::date, (r.after->>'dueDate')::date))
  FROM receipts r WHERE r.kind='task' AND r."targetId"=t.id AND r.after ?| array['planDate','dueDate']
    AND r.after->>'status'='completed' AND r.before->>'status' IS DISTINCT FROM 'completed'
  ORDER BY r."createdAt" DESC LIMIT 1
), GREATEST(0, (t."completedAt" AT TIME ZONE 'Asia/Shanghai')::date - LEAST(t."planDate", t."dueDate")))
WHERE t.status='completed' AND t."completedAt" IS NOT NULL AND t."delayAtCompletion" IS NULL;
UPDATE projects p SET "completedAt"=(
  SELECT r."createdAt" FROM receipts r WHERE r.kind='project' AND r."targetId"=p.id
    AND r.after->>'status'='completed' AND r.before->>'status' IS DISTINCT FROM 'completed'
  ORDER BY r."createdAt" DESC LIMIT 1
) WHERE status='completed' AND "completedAt" IS NULL;
UPDATE milestones m SET "completedAt"=(
  SELECT r."createdAt" FROM receipts r WHERE r.kind='milestone' AND r."targetId"=m.id
    AND r.after->>'status'='completed' AND r.before->>'status' IS DISTINCT FROM 'completed'
  ORDER BY r."createdAt" DESC LIMIT 1
) WHERE status='completed' AND "completedAt" IS NULL;
UPDATE tasks t SET "cancelledAt"=(
  SELECT r."createdAt" FROM receipts r WHERE r.kind='task' AND r."targetId"=t.id
    AND r.after->>'status'='cancelled' AND r.before->>'status' IS DISTINCT FROM 'cancelled'
  ORDER BY r."createdAt" DESC LIMIT 1
) WHERE status='cancelled' AND "cancelledAt" IS NULL;
CREATE INDEX IF NOT EXISTS entries_focus_active ON learning_entries ("focusSessionId")
  WHERE "deletedAt" IS NULL AND "focusSessionId" IS NOT NULL;

-- Organization is a workspace preference, independent of project versions,
-- modification dates, activity history and pending edits.
CREATE TABLE IF NOT EXISTS project_order_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  version integer NOT NULL DEFAULT 1,
  pinned uuid[] NOT NULL DEFAULT '{}',
  manual uuid[] NOT NULL DEFAULT '{}',
  sort jsonb NOT NULL CHECK (jsonb_typeof(sort)='object')
);

-- A window opened while a project was in the trash cannot silently unpin
-- it after a restore. This also covers changes made by undo.
CREATE OR REPLACE FUNCTION project_order_lifecycle() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP='DELETE' THEN
    UPDATE project_order_settings SET version=version+1,
      pinned=array_remove(pinned, OLD.id), manual=array_remove(manual, OLD.id)
    WHERE OLD.id=ANY(pinned) OR OLD.id=ANY(manual);
  ELSIF NEW."deletedAt" IS DISTINCT FROM OLD."deletedAt" THEN
    UPDATE project_order_settings SET version=version+1 WHERE OLD.id=ANY(pinned) OR OLD.id=ANY(manual);
  END IF;
  RETURN NULL;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='projects'::regclass AND tgname='project_order_changed') THEN
    CREATE TRIGGER project_order_changed AFTER UPDATE OF "deletedAt" OR DELETE ON projects
      FOR EACH ROW EXECUTE FUNCTION project_order_lifecycle();
  END IF;
END $$;

-- No row until the first customization. Existing installations keep the
-- default order and their per-browser compact preference until then.
CREATE TABLE IF NOT EXISTS navigation_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  items jsonb NOT NULL CHECK (jsonb_typeof(items)='array'),
  compact boolean,
  revision uuid NOT NULL DEFAULT gen_random_uuid()
);

-- Cross-device Today View component layout and custom widget cards.
-- The JSON payload is validated by server/home-layout.mjs before writes.
CREATE TABLE IF NOT EXISTS home_layout_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  widgets jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(widgets)='array'),
  columns integer NOT NULL DEFAULT 8 CHECK (columns IN (4, 8)),
  "rowHeight" integer NOT NULL DEFAULT 64 CHECK ("rowHeight" BETWEEN 48 AND 96),
  gap integer NOT NULL DEFAULT 14 CHECK (gap BETWEEN 4 AND 40),
  revision uuid NOT NULL DEFAULT gen_random_uuid()
);

-- Migrate the component board to eight literal grid columns. A previous
-- four-column payload is accepted for one compatibility window, while built-in
-- cards are re-seeded from the client defaults and custom cards are preserved.
DO $$
BEGIN
  IF to_regclass('home_layout_settings') IS NOT NULL THEN
    -- Older installs used a twelve-column board and a 20px row. Remove both
    -- old checks before normalizing the metadata so this migration is safe to
    -- run repeatedly on an existing database.
    ALTER TABLE home_layout_settings DROP CONSTRAINT IF EXISTS home_layout_settings_columns_check;
    ALTER TABLE home_layout_settings DROP CONSTRAINT IF EXISTS home_layout_settings_row_height_check;
    -- Convert legacy 12-column frames in place. The guard keeps normalized
    -- rows from being converted repeatedly, while old wide frames trigger a
    -- one-time conversion for every item.
    UPDATE home_layout_settings AS settings
      SET widgets = (
        SELECT COALESCE(
          jsonb_agg(
            jsonb_set(
              element.item,
              '{frame}',
              jsonb_build_object(
                'x', LEAST(3, GREATEST(0, FLOOR(COALESCE((element.item->'frame'->>'x')::numeric, 0) / 3)::int)),
                'y', LEAST(72, GREATEST(0, FLOOR(COALESCE((element.item->'frame'->>'y')::numeric, 0) / 4)::int)),
                'w', LEAST(4, GREATEST(1, CEIL(COALESCE((element.item->'frame'->>'w')::numeric, 1) / 3)::int)),
                'h', LEAST(32, GREATEST(1, CEIL(COALESCE((element.item->'frame'->>'h')::numeric, 1) / 4)::int))
              ),
              true
            ) ORDER BY element.position
          ),
          '[]'::jsonb
        )
        FROM jsonb_array_elements(settings.widgets) WITH ORDINALITY AS element(item, position)
      )
      WHERE EXISTS (
        SELECT 1 FROM jsonb_array_elements(settings.widgets) AS candidate(item)
        WHERE COALESCE((candidate.item->'frame'->>'x')::int, 0) > 3
           OR COALESCE((candidate.item->'frame'->>'w')::int, 1) > 4
      );
    UPDATE home_layout_settings
      SET widgets = COALESCE(
        (
          SELECT jsonb_agg(element.item ORDER BY element.position)
          FROM jsonb_array_elements(widgets) WITH ORDINALITY AS element(item, position)
          WHERE element.item->>'kind' IN ('custom', 'stack')
        ),
        '[]'::jsonb
      ),
      columns = 8,
      "rowHeight" = 64
      WHERE columns = 4;
    UPDATE home_layout_settings
      SET columns = 8, "rowHeight" = 64
      WHERE columns NOT IN (4, 8) OR "rowHeight" < 48 OR "rowHeight" > 96;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'home_layout_settings'::regclass
        AND conname = 'home_layout_settings_columns_check'
    ) THEN
      ALTER TABLE home_layout_settings
        ADD CONSTRAINT home_layout_settings_columns_check CHECK (columns IN (4, 8));
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_constraint
      WHERE conrelid = 'home_layout_settings'::regclass
        AND conname = 'home_layout_settings_row_height_check'
    ) THEN
      ALTER TABLE home_layout_settings
        ADD CONSTRAINT home_layout_settings_row_height_check CHECK ("rowHeight" BETWEEN 48 AND 96);
    END IF;
  END IF;
END $$;

-- Calendar now lives inside Tasks. Preserve the order, custom icons and
-- labels of every other pin, including temporarily unavailable extensions.
UPDATE navigation_settings
SET items = (
  SELECT COALESCE(jsonb_agg(item ORDER BY position), '[]'::jsonb)
  FROM jsonb_array_elements(items) WITH ORDINALITY AS pins(item, position)
  WHERE item->>'key' IS DISTINCT FROM 'calendar'
), revision = gen_random_uuid()
WHERE items @> '[{"key":"calendar"}]'::jsonb;

-- All state readers share a transactionally consistent revision, including
-- local MCP writes and worker processes. Rollback also rolls back the revision.
-- A linked reservation uses its task's title and plan date, including after
-- a reschedule or undo. A standalone reservation owns both fields.
CREATE TABLE IF NOT EXISTS calendar_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "taskId" uuid UNIQUE REFERENCES tasks(id) ON DELETE CASCADE,
  date date, title text,
  "start" time(0) NOT NULL, "end" time(0) NOT NULL,
  "appliedVersion" integer, "addedPlan" boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1,
  CHECK ("start" < "end"),
  CHECK (("taskId" IS NULL AND date IS NOT NULL AND title IS NOT NULL) OR
         ("taskId" IS NOT NULL AND date IS NULL AND title IS NULL))
);
CREATE TABLE IF NOT EXISTS calendar_preferences (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  hours jsonb, version integer NOT NULL DEFAULT 1
);
INSERT INTO calendar_preferences DEFAULT VALUES ON CONFLICT DO NOTHING;

-- Keep explicit alarms independent of the schedule derived from a date or block.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "autoRemind" boolean NOT NULL DEFAULT true;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS "planTime" text CHECK (
  "planTime" IS NULL OR ("planDate" IS NOT NULL AND "planTime" ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$')
);
ALTER TABLE projects ADD COLUMN IF NOT EXISTS "autoRemind" boolean NOT NULL DEFAULT true;
ALTER TABLE milestones ADD COLUMN IF NOT EXISTS "autoRemind" boolean NOT NULL DEFAULT true;
ALTER TABLE calendar_blocks ADD COLUMN IF NOT EXISTS "autoRemind" boolean NOT NULL DEFAULT true;
CREATE TABLE IF NOT EXISTS auto_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  "taskId" uuid REFERENCES tasks(id) ON DELETE CASCADE,
  "projectId" uuid REFERENCES projects(id) ON DELETE CASCADE,
  "milestoneId" uuid REFERENCES milestones(id) ON DELETE CASCADE,
  "blockId" uuid REFERENCES calendar_blocks(id) ON DELETE CASCADE,
  CHECK (num_nonnulls("taskId","projectId","milestoneId","blockId")=1),
  "scheduledAt" timestamptz NOT NULL, "eventAt" timestamptz NOT NULL,
  minutes integer NOT NULL CHECK (minutes>=0), label text NOT NULL,
  visible boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','sending','sent','missed','failed','unknown','skipped')),
  "claimedAt" timestamptz, "sentAt" timestamptz, delayed boolean NOT NULL DEFAULT false, error text,
  UNIQUE NULLS NOT DISTINCT ("taskId","projectId","milestoneId","blockId","scheduledAt")
);
CREATE INDEX IF NOT EXISTS auto_reminders_due ON auto_reminders("scheduledAt") WHERE status='pending';
CREATE INDEX IF NOT EXISTS auto_reminders_project ON auto_reminders("projectId") WHERE "projectId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS auto_reminders_milestone ON auto_reminders("milestoneId") WHERE "milestoneId" IS NOT NULL;
CREATE INDEX IF NOT EXISTS auto_reminders_block ON auto_reminders("blockId") WHERE "blockId" IS NOT NULL;
CREATE TABLE IF NOT EXISTS auto_reminder_migrations (version integer PRIMARY KEY);

-- Removing a task's plan date also unschedules its time. Soft delete/cancel
-- merely hides the reservation so restoring the task keeps its time.
CREATE OR REPLACE FUNCTION unschedule_task_block() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM calendar_blocks WHERE "taskId"=NEW.id;
  RETURN NULL;
END $$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='tasks'::regclass AND tgname='unschedule_block') THEN
    CREATE TRIGGER unschedule_block AFTER UPDATE OF "planDate" ON tasks
      FOR EACH ROW WHEN (OLD."planDate" IS NOT NULL AND NEW."planDate" IS NULL)
      EXECUTE FUNCTION unschedule_task_block();
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS workspace_revision (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  token uuid NOT NULL DEFAULT gen_random_uuid()
);
INSERT INTO workspace_revision DEFAULT VALUES ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION bump_workspace_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('soulstack.revision_dirty', true) IS DISTINCT FROM 'yes' THEN
    UPDATE workspace_revision SET token=gen_random_uuid() WHERE singleton;
    PERFORM set_config('soulstack.revision_dirty', 'yes', true);
  END IF;
  RETURN NULL;
END $$;

DO $$
DECLARE
  source_table text;
BEGIN
  FOREACH source_table IN ARRAY ARRAY[
    'calendar_blocks','calendar_preferences','projects','tasks','milestones','reminders','auto_reminders','memories','tags','memory_tags','conversations',
    'proposals','approvals','approval_settings','receipts','chat_threads','chat_sections','chat_sidebar_projects',
    'model_defaults','attachments','conversation_attachments',
    'task_uploads','project_uploads','task_file_removals','project_file_removals','observation_decisions','observation_evidence',
    'task_series','people','relations','person_fields','person_field_values','relation_types',
    'birthday_config','birthday_reminders','learning_plans','learning_stages','learning_entries',
    'learning_plan_uploads','learning_plan_file_removals','learning_entry_uploads','learning_entry_file_removals',
    'focus_sessions','focus_reviews','focus_review_uploads','learning_blockers','learning_cards','learning_card_reviews','learning_card_uploads',
    'learning_card_file_removals','learning_review_config','learning_resources','automations','automation_runs',
    'meetings','meeting_audios','meeting_speakers','meeting_segments','task_subtasks','task_notes','task_links',
    'task_people','mcp_config','mcp_servers','mcp_audit_logs','task_note_attachments','holiday_config',
    'holiday_overrides','project_categories','installed_modules','custom_extensions','custom_extension_items',
    'github_star_repos','github_star_categories',
    'memory_conflict_dismissals','workspace_dirs','notification_channels','notification_routes',
    'notification_settings','notification_deliveries','navigation_settings','home_layout_settings','project_order_settings'
  ] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=source_table::regclass AND tgname='workspace_changed') THEN
      EXECUTE format('CREATE TRIGGER workspace_changed AFTER INSERT OR UPDATE OR DELETE ON %I
        FOR EACH ROW EXECUTE FUNCTION bump_workspace_revision()', source_table);
    END IF;
  END LOOP;
END $$;

-- The device cookie itself is never stored here. Login rows are excluded
-- from workspace dumps and removed on disconnect, expiry or uninstall.
CREATE TABLE IF NOT EXISTS music_source_logins (
  device_key text PRIMARY KEY,
  provider text NOT NULL CHECK (provider IN ('qq', 'kugou')),
  account_cipher text NOT NULL,
  remember_until timestamptz NOT NULL,
  provider_until timestamptz,
  refresh_at timestamptz
);

-- Only explicitly imported track metadata belongs here. The account
-- namespace comes from the authenticated QQ profile, never the browser.
CREATE TABLE IF NOT EXISTS music_qq_playlists (
  library_key text NOT NULL,
  playlist_id text NOT NULL,
  title text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('liked', 'created', 'collected')),
  tracks jsonb NOT NULL CHECK (jsonb_typeof(tracks) = 'array'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (library_key, playlist_id)
);

-- Destructive extension confirmations are bound to the data the owner saw.
-- A change to a different workbench should not invalidate an unrelated approval.
CREATE TABLE IF NOT EXISTS module_revisions (
  "moduleId" text PRIMARY KEY,
  revision uuid NOT NULL DEFAULT gen_random_uuid()
);
INSERT INTO module_revisions("moduleId")
  SELECT "moduleId" FROM installed_modules UNION SELECT id FROM custom_extensions
  ON CONFLICT DO NOTHING;

CREATE OR REPLACE FUNCTION bump_module_revision() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  identifier text := TG_ARGV[0];
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'media_downloads','video_encodings' THEN
      -- Byte counters change often. Only lifecycle changes invalidate approval snapshots.
      IF TG_OP='UPDATE' AND NEW.status=OLD.status THEN RETURN NULL; END IF;
    WHEN 'installed_modules' THEN identifier := COALESCE(NEW."moduleId",OLD."moduleId");
    WHEN 'custom_extensions' THEN identifier := COALESCE(NEW.id,OLD.id);
    WHEN 'custom_extension_items' THEN identifier := COALESCE(NEW."extensionId",OLD."extensionId");
    ELSE NULL;
  END CASE;
  INSERT INTO module_revisions("moduleId") VALUES(identifier)
    ON CONFLICT ("moduleId") DO UPDATE SET revision=excluded.revision;
  RETURN NULL;
END $$;
DO $$
DECLARE
  source_table text;
  mod text;
BEGIN
  FOREACH source_table IN ARRAY ARRAY[
    'installed_modules','custom_extensions','custom_extension_items',
    'db_connections','db_query_history','db_console_tabs','db_saved_queries',
    'mcp_config','mcp_servers','mcp_audit_logs',
    'media_downloads','video_encodings','music_qq_playlists','github_stars_config','github_star_repos','github_star_categories'
  ] LOOP
    mod := CASE split_part(source_table,'_',1)
      WHEN 'db' THEN 'db-studio' WHEN 'mcp' THEN 'mcp' WHEN 'github' THEN 'github-stars'
      WHEN 'media' THEN 'media-downloads' WHEN 'video' THEN 'video-encoder'
      WHEN 'music' THEN 'music-player' ELSE '' END;
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=source_table::regclass AND tgname='module_changed') THEN
      EXECUTE format('CREATE TRIGGER module_changed AFTER INSERT OR UPDATE OR DELETE ON %I
        FOR EACH ROW EXECUTE FUNCTION bump_module_revision(%L)', source_table, mod);
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid='module_revisions'::regclass AND tgname='workspace_changed') THEN
    CREATE TRIGGER workspace_changed AFTER INSERT OR UPDATE OR DELETE ON module_revisions
      FOR EACH ROW EXECUTE FUNCTION bump_workspace_revision();
  END IF;
END $$;

-- Markdown is the source of truth. The note catalog is fetched separately
-- from /api/state, so typing never sends an entire vault to other pages.
CREATE TABLE IF NOT EXISTS note_library (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision uuid NOT NULL DEFAULT gen_random_uuid(),
  "agentEnabled" boolean NOT NULL DEFAULT true,
  "allowNew" boolean NOT NULL DEFAULT true,
  folders text[] NOT NULL DEFAULT '{}'
);
ALTER TABLE note_library ADD COLUMN IF NOT EXISTS epoch uuid NOT NULL DEFAULT gen_random_uuid();
INSERT INTO note_library(singleton) VALUES(true) ON CONFLICT DO NOTHING;
CREATE TABLE IF NOT EXISTS note_pages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  path text NOT NULL, "pathKey" text NOT NULL, markdown text NOT NULL DEFAULT '',
  tags text[] NOT NULL DEFAULT '{}', aliases text[] NOT NULL DEFAULT '{}',
  links jsonb NOT NULL DEFAULT '[]', snippet text NOT NULL DEFAULT '',
  "openTasks" integer NOT NULL DEFAULT 0, "taskCount" integer NOT NULL DEFAULT 0,
  pinned boolean NOT NULL DEFAULT false,
  "agentAllowed" boolean NOT NULL DEFAULT false, sensitive boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1, "createdAt" timestamptz NOT NULL DEFAULT now(),
  "updatedAt" timestamptz NOT NULL DEFAULT now(), "deletedAt" timestamptz
);
-- JavaScript folds Unicode at write time. macOS installs run with LC_CTYPE=C,
-- so database lower() alone misses non-ASCII equivalents.
ALTER TABLE note_pages ADD COLUMN IF NOT EXISTS "searchText" text;
ALTER TABLE note_pages ADD COLUMN IF NOT EXISTS attributes jsonb NOT NULL DEFAULT '{}';
ALTER TABLE note_pages ADD COLUMN IF NOT EXISTS archived boolean NOT NULL DEFAULT false;
ALTER TABLE note_pages ADD COLUMN IF NOT EXISTS "dailyDate" text;
CREATE UNIQUE INDEX IF NOT EXISTS note_daily_date ON note_pages("dailyDate") WHERE "deletedAt" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS note_active_path ON note_pages("pathKey") WHERE "deletedAt" IS NULL;
CREATE INDEX IF NOT EXISTS note_recent ON note_pages("updatedAt" DESC) WHERE "deletedAt" IS NULL;
CREATE TABLE IF NOT EXISTS note_history (
  "noteId" uuid NOT NULL REFERENCES note_pages(id) ON DELETE CASCADE,
  version integer NOT NULL, path text NOT NULL, markdown text NOT NULL,
  reason text NOT NULL, "savedAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("noteId",version)
);
CREATE TABLE IF NOT EXISTS note_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), path text NOT NULL,
  "pathKey" text NOT NULL UNIQUE, content bytea NOT NULL,
  size integer GENERATED ALWAYS AS (octet_length(content)) STORED,
  "createdAt" timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS note_task_links (
  "noteId" uuid NOT NULL REFERENCES note_pages(id) ON DELETE CASCADE,
  version integer NOT NULL, line integer NOT NULL, "taskId" uuid NOT NULL,
  PRIMARY KEY ("noteId",version,line)
);
CREATE OR REPLACE FUNCTION bump_note_revision() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE note_library SET revision=gen_random_uuid() WHERE singleton;
  RETURN NULL;
END $$;
DO $$
DECLARE source_table text;
BEGIN
  FOREACH source_table IN ARRAY ARRAY['note_pages','note_assets'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid=source_table::regclass AND tgname='note_changed') THEN
      EXECUTE format('CREATE TRIGGER note_changed AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH STATEMENT EXECUTE FUNCTION bump_note_revision()',source_table);
    END IF;
  END LOOP;
END $$;
ALTER TABLE conversations ADD COLUMN IF NOT EXISTS "noteSources" jsonb NOT NULL DEFAULT '[]';
-- A relation never copies a source's text into another workspace record.
-- Route fragments survive trash/restore; an unresolved link remains removable.
CREATE TABLE IF NOT EXISTS note_relations (
  "noteId" uuid NOT NULL REFERENCES note_pages(id) ON DELETE CASCADE,
  route text NOT NULL,
  label text NOT NULL DEFAULT '',
  pinned boolean NOT NULL DEFAULT false,
  "sourceStamp" text,
  "createdAt" timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY ("noteId", route)
);
CREATE INDEX IF NOT EXISTS note_relations_reverse ON note_relations(route,"noteId");
-- A task link in imported Markdown is just a link, never a write permission.
-- Only explicitly bound rows participate in synchronized checkboxes.
CREATE TABLE IF NOT EXISTS note_task_bindings (
  "noteId" uuid NOT NULL REFERENCES note_pages(id) ON DELETE CASCADE,
  "taskId" uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  PRIMARY KEY ("noteId", "taskId")
);
CREATE INDEX IF NOT EXISTS note_task_bindings_reverse ON note_task_bindings("taskId","noteId");
