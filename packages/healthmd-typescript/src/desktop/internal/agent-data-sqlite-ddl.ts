// Agent Data database definitions matched against the incumbent SQLite catalog.
export const schemaV1 = `CREATE TABLE IF NOT EXISTS store_meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS artifacts (
    artifact_id TEXT PRIMARY KEY,
    byte_count INTEGER NOT NULL,
    media_type TEXT NOT NULL,
    physical_format TEXT NOT NULL CHECK (physical_format IN ('json', 'ndjson')),
    capture_status TEXT NOT NULL,
    record_count INTEGER NOT NULL,
    payload BLOB NOT NULL,
    first_imported_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS artifact_schemas (
    artifact_id TEXT NOT NULL REFERENCES artifacts(artifact_id),
    position INTEGER NOT NULL,
    schema TEXT NOT NULL,
    schema_version INTEGER,
    PRIMARY KEY (artifact_id, position)
);
CREATE TABLE IF NOT EXISTS artifact_detail_levels (
    artifact_id TEXT NOT NULL REFERENCES artifacts(artifact_id),
    detail_level TEXT NOT NULL CHECK (detail_level IN ('common', 'lossless')),
    PRIMARY KEY (artifact_id, detail_level)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS records (
    record_id TEXT PRIMARY KEY,
    artifact_id TEXT NOT NULL REFERENCES artifacts(artifact_id),
    locator_type TEXT NOT NULL CHECK (locator_type IN ('json_pointer', 'ndjson_line')),
    locator_value TEXT NOT NULL,
    metric_ids TEXT NOT NULL,
    source_id TEXT NOT NULL,
    source_schema TEXT NOT NULL,
    source_schema_version INTEGER,
    detail_level TEXT NOT NULL CHECK (detail_level IN ('common', 'lossless')),
    owner_date TEXT,
    start_time TEXT,
    end_time TEXT,
    capture_status TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS records_artifact ON records(artifact_id);
CREATE INDEX IF NOT EXISTS records_detail ON records(detail_level);
CREATE TABLE IF NOT EXISTS artifact_sources (
    artifact_id TEXT NOT NULL REFERENCES artifacts(artifact_id),
    relative_path TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    PRIMARY KEY (artifact_id, relative_path)
);
CREATE TABLE IF NOT EXISTS supersessions (
    relative_path TEXT NOT NULL,
    superseded_artifact_id TEXT NOT NULL,
    superseding_artifact_id TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    PRIMARY KEY (relative_path, superseded_artifact_id, superseding_artifact_id)
) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS imports (
    import_id INTEGER PRIMARY KEY AUTOINCREMENT,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    source_directory TEXT NOT NULL,
    scanned_file_count INTEGER NOT NULL,
    imported_count INTEGER NOT NULL DEFAULT 0,
    duplicate_count INTEGER NOT NULL DEFAULT 0,
    ignored_count INTEGER NOT NULL DEFAULT 0,
    invalid_count INTEGER NOT NULL DEFAULT 0
);`;

export const schemaV2 = `CREATE TABLE IF NOT EXISTS ingested_partitions (
    ingest_sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    revision_id TEXT NOT NULL UNIQUE REFERENCES artifacts(artifact_id),
    owner_date TEXT NOT NULL,
    completeness TEXT NOT NULL CHECK (completeness IN ('complete', 'partial')),
    covered_owner_dates TEXT,
    byte_count INTEGER NOT NULL,
    accepted_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ingested_partitions_partition ON ingested_partitions(owner_date);`;
