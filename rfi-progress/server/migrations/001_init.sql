-- RFI workflow with layer-wise progress monitoring: initial schema.
-- Chainage is stored as integer metres of *position* along the actual road
-- (see server/src/domain/chainage.ts). Ranges are half-open: [from_m, to_m).

CREATE EXTENSION IF NOT EXISTS btree_gist;

CREATE TABLE company (
  id    SERIAL PRIMARY KEY,
  name  TEXT NOT NULL UNIQUE
);

CREATE TABLE app_user (
  id             SERIAL PRIMARY KEY,
  username       TEXT NOT NULL UNIQUE,
  full_name      TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('ADMIN', 'CONTRACTOR', 'ENGINEER', 'PM')),
  company_id     INT REFERENCES company(id),
  password_hash  TEXT NOT NULL,
  active         BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (role <> 'CONTRACTOR' OR company_id IS NOT NULL)
);

CREATE TABLE package (
  id                     SERIAL PRIMARY KEY,
  code                   TEXT NOT NULL UNIQUE,
  name                   TEXT NOT NULL,
  start_m                INT NOT NULL DEFAULT 0,      -- chainage label at the start (0+000)
  end_m                  INT NOT NULL,                -- chainage label at the end (20+000)
  contractor_company_id  INT REFERENCES company(id),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (end_m > start_m)
);

-- Variant C: realignment. "At back_m the chainage jumps to ahead_m."
CREATE TABLE chainage_equation (
  id          SERIAL PRIMARY KEY,
  package_id  INT NOT NULL REFERENCES package(id) ON DELETE CASCADE,
  back_m      INT NOT NULL,
  ahead_m     INT NOT NULL,
  note        TEXT,
  UNIQUE (package_id, back_m)
);

-- Which packages a contractor or engineer works on (PM and admin see all).
CREATE TABLE user_package (
  user_id     INT NOT NULL REFERENCES app_user(id) ON DELETE CASCADE,
  package_id  INT NOT NULL REFERENCES package(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, package_id)
);

-- Layer order, bottom (seq 1) to top. Variant A: curing_hours is the wait after
-- an approval of THIS layer before the layer above may be requested on it.
CREATE TABLE layer (
  id            SERIAL PRIMARY KEY,
  code          TEXT NOT NULL UNIQUE,
  name          TEXT NOT NULL,
  seq           INT NOT NULL UNIQUE,
  curing_hours  INT NOT NULL DEFAULT 0 CHECK (curing_hours >= 0)
);

CREATE TABLE rfi_counter (
  package_id  INT NOT NULL REFERENCES package(id),
  layer_id    INT NOT NULL REFERENCES layer(id),
  last_no     INT NOT NULL DEFAULT 0,
  PRIMARY KEY (package_id, layer_id)
);

CREATE TABLE rfi (
  id                     SERIAL PRIMARY KEY,
  package_id             INT NOT NULL REFERENCES package(id),
  layer_id               INT NOT NULL REFERENCES layer(id),
  base_no                INT NOT NULL,                 -- 42 in PKG1/GSB/0042/R1
  revision               INT NOT NULL DEFAULT 0,       -- 1  in PKG1/GSB/0042/R1
  rfi_number             TEXT NOT NULL UNIQUE,
  from_m                 INT NOT NULL,
  to_m                   INT NOT NULL,
  status                 TEXT NOT NULL CHECK (status IN
                           ('DRAFT','SUBMITTED','SCHEDULED','INSPECTED','APPROVED','REJECTED','PARTLY_APPROVED')),
  description            TEXT NOT NULL DEFAULT '',
  parent_id              INT REFERENCES rfi(id),       -- previous revision
  is_correction          BOOLEAN NOT NULL DEFAULT FALSE, -- created from the rejected part of a partial approval
  created_by             INT NOT NULL REFERENCES app_user(id),
  created_at             TIMESTAMPTZ NOT NULL,
  submitted_by           INT REFERENCES app_user(id),
  submitted_at           TIMESTAMPTZ,
  scheduled_by           INT REFERENCES app_user(id),
  scheduled_at           TIMESTAMPTZ,
  inspection_planned_at  TIMESTAMPTZ,
  inspected_by           INT REFERENCES app_user(id),
  inspected_at           TIMESTAMPTZ,
  inspection_notes       TEXT,
  decided_by             INT REFERENCES app_user(id),
  decided_at             TIMESTAMPTZ,
  decision_remarks       TEXT,
  approved_from_m        INT,
  approved_to_m          INT,
  at_risk                BOOLEAN NOT NULL DEFAULT FALSE, -- Variant B
  at_risk_reason         TEXT,
  version                INT NOT NULL DEFAULT 1,        -- optimistic lock
  last_action            TEXT,
  last_action_by         INT REFERENCES app_user(id),
  last_action_at         TIMESTAMPTZ,
  CHECK (to_m > from_m),
  CHECK (approved_from_m IS NULL OR (approved_from_m >= from_m AND approved_to_m <= to_m AND approved_to_m > approved_from_m)),
  UNIQUE (package_id, layer_id, base_no, revision),
  -- Defence in depth: two open RFIs for the same layer can never overlap, even if
  -- the application check were bypassed.
  EXCLUDE USING gist (package_id WITH =, layer_id WITH =, int4range(from_m, to_m) WITH &&)
    WHERE (status IN ('SUBMITTED','SCHEDULED','INSPECTED'))
);
CREATE INDEX rfi_pkg_layer_status ON rfi (package_id, layer_id, status);
CREATE INDEX rfi_parent ON rfi (parent_id);

-- Variant B
CREATE TABLE revocation (
  id             SERIAL PRIMARY KEY,
  package_id     INT NOT NULL REFERENCES package(id),
  layer_id       INT NOT NULL REFERENCES layer(id),
  from_m         INT NOT NULL,
  to_m           INT NOT NULL,
  reason         TEXT NOT NULL,
  lab_reference  TEXT,
  revoked_by     INT NOT NULL REFERENCES app_user(id),
  revoked_at     TIMESTAMPTZ NOT NULL,
  affected       JSONB NOT NULL DEFAULT '[]',
  CHECK (to_m > from_m)
);

-- The ONLY source of progress. One row per approved stretch. A revocation never
-- deletes a row: it sets revoked_at, and splits the row so the parts that stay
-- approved keep their original approval date (which keeps "as on date" correct).
CREATE TABLE approved_stretch (
  id             SERIAL PRIMARY KEY,
  package_id     INT NOT NULL REFERENCES package(id),
  layer_id       INT NOT NULL REFERENCES layer(id),
  rfi_id         INT NOT NULL REFERENCES rfi(id),
  from_m         INT NOT NULL,
  to_m           INT NOT NULL,
  approved_at    TIMESTAMPTZ NOT NULL,
  approved_by    INT NOT NULL REFERENCES app_user(id),
  revoked_at     TIMESTAMPTZ,
  revocation_id  INT REFERENCES revocation(id),   -- set on the piece that was revoked
  split_from_id  INT REFERENCES approved_stretch(id),
  CHECK (to_m > from_m),
  -- Defence in depth: active approvals of one layer can never overlap.
  EXCLUDE USING gist (package_id WITH =, layer_id WITH =, int4range(from_m, to_m) WITH &&)
    WHERE (revoked_at IS NULL)
);
CREATE INDEX approved_stretch_pkg_layer ON approved_stretch (package_id, layer_id);

CREATE TABLE plan_upload (
  id           SERIAL PRIMARY KEY,
  package_id   INT NOT NULL REFERENCES package(id),
  uploaded_by  INT NOT NULL REFERENCES app_user(id),
  uploaded_at  TIMESTAMPTZ NOT NULL,
  file_name    TEXT,
  row_count    INT NOT NULL
);

CREATE TABLE plan_row (
  id          SERIAL PRIMARY KEY,
  upload_id   INT NOT NULL REFERENCES plan_upload(id),
  package_id  INT NOT NULL REFERENCES package(id),
  layer_id    INT NOT NULL REFERENCES layer(id),
  month       TEXT NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  planned_km  NUMERIC(8,3) NOT NULL CHECK (planned_km >= 0),
  UNIQUE (upload_id, layer_id, month)
);

CREATE TABLE setting (
  key    TEXT PRIMARY KEY,
  value  JSONB NOT NULL
);

-- ---------------------------------------------------------------------------
-- Audit trail: who, what, old value, new value, when. Written by triggers so no
-- code path can forget it, and append-only so nobody can edit or delete it.
-- ---------------------------------------------------------------------------
CREATE TABLE audit_log (
  id          BIGSERIAL PRIMARY KEY,
  at          TIMESTAMPTZ NOT NULL,
  user_id     INT,
  username    TEXT,
  action      TEXT,          -- business action, e.g. rfi.approve
  entity      TEXT NOT NULL, -- table name
  entity_id   TEXT,
  op          TEXT NOT NULL, -- INSERT / UPDATE / DELETE
  old_values  JSONB NOT NULL DEFAULT '{}',
  new_values  JSONB NOT NULL DEFAULT '{}'
);
CREATE INDEX audit_entity ON audit_log (entity, entity_id);
CREATE INDEX audit_at ON audit_log (at);

CREATE FUNCTION audit_capture() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  o JSONB := '{}';
  n JSONB := '{}';
  oj JSONB;
  nj JSONB;
  k TEXT;
  ent_id TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    nj := to_jsonb(NEW);
    n := nj - 'password_hash';
    ent_id := COALESCE(nj->>'id', nj->>'key', nj->>'user_id');
  ELSIF TG_OP = 'DELETE' THEN
    oj := to_jsonb(OLD);
    o := oj - 'password_hash';
    ent_id := COALESCE(oj->>'id', oj->>'key', oj->>'user_id');
  ELSE
    oj := to_jsonb(OLD);
    nj := to_jsonb(NEW);
    ent_id := COALESCE(nj->>'id', nj->>'key', nj->>'user_id');
    FOR k IN SELECT jsonb_object_keys(nj) LOOP
      CONTINUE WHEN k IN ('version', 'last_action', 'last_action_by', 'last_action_at');
      IF oj->k IS DISTINCT FROM nj->k THEN
        IF k = 'password_hash' THEN
          o := o || jsonb_build_object('password', '(hidden)');
          n := n || jsonb_build_object('password', '(changed)');
        ELSE
          o := o || jsonb_build_object(k, oj->k);
          n := n || jsonb_build_object(k, nj->k);
        END IF;
      END IF;
    END LOOP;
    IF n = '{}'::jsonb THEN
      RETURN NULL;
    END IF;
  END IF;
  INSERT INTO audit_log (at, user_id, username, action, entity, entity_id, op, old_values, new_values)
  VALUES (
    COALESCE(NULLIF(current_setting('app.now', true), '')::timestamptz, now()),
    NULLIF(current_setting('app.user_id', true), '')::int,
    NULLIF(current_setting('app.username', true), ''),
    NULLIF(current_setting('app.action', true), ''),
    TG_TABLE_NAME, ent_id, TG_OP, o, n
  );
  RETURN NULL;
END $$;

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['company','app_user','package','chainage_equation','user_package','layer',
                           'rfi','revocation','approved_stretch','plan_upload','plan_row','setting'] LOOP
    EXECUTE format('CREATE TRIGGER %I AFTER INSERT OR UPDATE OR DELETE ON %I FOR EACH ROW EXECUTE FUNCTION audit_capture()',
                   t || '_audit', t);
  END LOOP;
END $$;

CREATE FUNCTION audit_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'audit_log is append-only: % is not allowed', TG_OP;
END $$;

CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION audit_append_only();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION audit_append_only();
