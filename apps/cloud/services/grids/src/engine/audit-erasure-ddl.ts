/** The only audit update exception: clear explicitly selected images, never change event metadata. */
export const auditNoUpdate = `CREATE TRIGGER grids_audit_no_update BEFORE UPDATE ON grids_audit WHEN NOT (
  NEW.id IS OLD.id AND NEW.at IS OLD.at AND NEW.actor IS OLD.actor AND NEW.table_name IS OLD.table_name
  AND NEW.row_id IS OLD.row_id AND NEW.op IS OLD.op AND EXISTS (
    SELECT 1 FROM grids_audit_erasures e WHERE e.audit_id = OLD.id
      AND e.job_id = (SELECT value FROM grids_meta WHERE key = 'audit_erasure')
      AND e.actor = (SELECT actor FROM grids_context WHERE id = 1)
      AND e.at = (SELECT now FROM grids_context WHERE id = 1)
      AND NEW.before IS CASE WHEN e.erase_before THEN NULL ELSE OLD.before END
      AND NEW.after IS CASE WHEN e.erase_after THEN NULL ELSE OLD.after END
  )) BEGIN SELECT RAISE(ABORT, 'grids:audit_append_only'); END`;

/** Content-free, append-only evidence. Jobs and audit IDs remain stable across retries and copies. */
export const auditErasureDdl = [
  `CREATE TABLE IF NOT EXISTS grids_audit_erasures (
    job_id TEXT NOT NULL, audit_id INTEGER NOT NULL REFERENCES grids_audit(id), table_id TEXT NOT NULL,
    actor TEXT NOT NULL, at TEXT NOT NULL, erase_before INTEGER NOT NULL CHECK (erase_before IN (0,1)),
    erase_after INTEGER NOT NULL CHECK (erase_after IN (0,1)), CHECK (erase_before OR erase_after),
    PRIMARY KEY (job_id,audit_id)) STRICT, WITHOUT ROWID`,
  `CREATE TRIGGER IF NOT EXISTS grids_audit_erasures_insert BEFORE INSERT ON grids_audit_erasures WHEN
    NEW.job_id IS NOT (SELECT value FROM grids_meta WHERE key = 'audit_erasure')
    OR NEW.actor IS NOT (SELECT actor FROM grids_context WHERE id = 1)
    OR NEW.at IS NOT (SELECT now FROM grids_context WHERE id = 1)
    OR EXISTS (SELECT 1 FROM grids_audit_erasures WHERE job_id=NEW.job_id AND audit_id=NEW.audit_id)
    BEGIN SELECT RAISE(ABORT, 'grids:audit_append_only'); END`,
  `CREATE TRIGGER IF NOT EXISTS grids_audit_erasures_update BEFORE UPDATE ON grids_audit_erasures
    BEGIN SELECT RAISE(ABORT, 'grids:audit_append_only'); END`,
  `CREATE TRIGGER IF NOT EXISTS grids_audit_erasures_delete BEFORE DELETE ON grids_audit_erasures
    BEGIN SELECT RAISE(ABORT, 'grids:audit_append_only'); END`,
  `CREATE TRIGGER IF NOT EXISTS grids_audit_event_insert BEFORE INSERT ON grids_meta WHEN NEW.key GLOB 'audit_event:*'
    AND (EXISTS (SELECT 1 FROM grids_meta WHERE key=NEW.key) OR NOT EXISTS (SELECT 1 FROM grids_audit_erasures e WHERE NEW.key='audit_event:'||e.audit_id
      AND e.job_id=(SELECT value FROM grids_meta WHERE key='audit_erasure')
      AND e.actor=(SELECT actor FROM grids_context WHERE id=1) AND e.at=(SELECT now FROM grids_context WHERE id=1)))
    BEGIN SELECT RAISE(ABORT, 'grids:audit_append_only'); END`,
  `CREATE TRIGGER IF NOT EXISTS grids_audit_event_update BEFORE UPDATE ON grids_meta
    WHEN OLD.key GLOB 'audit_event:*' OR NEW.key GLOB 'audit_event:*'
    BEGIN SELECT RAISE(ABORT, 'grids:audit_append_only'); END`,
  `CREATE TRIGGER IF NOT EXISTS grids_audit_event_delete BEFORE DELETE ON grids_meta WHEN OLD.key GLOB 'audit_event:*'
    BEGIN SELECT RAISE(ABORT, 'grids:audit_append_only'); END`,
];
