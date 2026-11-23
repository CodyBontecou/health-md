//! Bounded, read-only bookkeeping witnesses for the sealed import comparator.

use rusqlite::{Connection, Row};
use serde_json::{Value, json};

use super::{ImportIndexObserver, read_content_revision};

const MAX_CANDIDATES: usize = 32;
const MAX_ROWS: usize = 256;

pub(super) struct ImportBookkeeping {
    version: i64,
    preimage: Value,
    pub(super) candidates: Vec<Value>,
    pub(super) mutations: Vec<Value>,
}

impl ImportBookkeeping {
    pub(super) fn start(connection: &Connection, count: usize) -> Option<Self> {
        if count > MAX_CANDIDATES {
            return None;
        }
        let version = data_version(connection)?;
        let snapshot = connection.unchecked_transaction().ok()?;
        let (artifacts, records): (i64, i64) = snapshot
            .query_row(
                "SELECT (SELECT COUNT(*) FROM artifacts), (SELECT COUNT(*) FROM records)",
                [],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .ok()?;
        if artifacts > i64::try_from(MAX_ROWS).ok()? {
            return None;
        }
        let ids = rows(
            &snapshot,
            "SELECT artifact_id FROM artifacts ORDER BY artifact_id LIMIT 257",
            |row| row.get::<_, String>(0),
        )?;
        let sources = rows(
            &snapshot,
            "SELECT relative_path, artifact_id FROM artifact_sources ORDER BY relative_path, artifact_id LIMIT 257",
            |row| {
                Ok(
                    json!({"relativePath":row.get::<_, String>(0)?,"artifactId":row.get::<_, String>(1)?}),
                )
            },
        )?;
        let edges = rows(
            &snapshot,
            "SELECT relative_path, superseded_artifact_id, superseding_artifact_id FROM supersessions \
             ORDER BY relative_path, superseded_artifact_id, superseding_artifact_id LIMIT 257",
            |row| {
                Ok(
                    json!({"relativePath":row.get::<_, String>(0)?,"supersededArtifactId":row.get::<_, String>(1)?,
                "supersedingArtifactId":row.get::<_, String>(2)?}),
                )
            },
        )?;
        let index_revision = read_content_revision(&snapshot).ok()?;
        snapshot.commit().ok()?;
        Some(Self {
            version,
            preimage: json!({
                "indexRevision":index_revision, "artifactCount":artifacts.to_string(), "recordCount":records.to_string(),
                "existingArtifactIds":ids,"sources":sources,"supersessions":edges
            }),
            candidates: Vec::with_capacity(count),
            mutations: Vec::with_capacity(count),
        })
    }

    pub(super) fn mutation(
        transaction: &Connection,
        path: &str,
        artifact_id: &str,
        inserted: bool,
        existed: bool,
        observations: usize,
        mut appended: Vec<&String>,
    ) -> Option<Value> {
        let records = if inserted {
            Some(
                transaction
                    .query_row(
                        "SELECT record_count FROM artifacts WHERE artifact_id = ?1",
                        [artifact_id],
                        |row| row.get::<_, i64>(0),
                    )
                    .ok()?
                    .to_string(),
            )
        } else {
            None
        };
        appended.sort_unstable();
        Some(json!({
            "relativePath":path, "artifactId":artifact_id, "insertedRecordCount":records,
            "association":if existed { "touch" } else { "insert" },
            "supersessionObservations":observations, "appendedSupersessions":appended,
            "indexRevisionAfter":read_content_revision(transaction).ok()?
        }))
    }

    pub(super) fn classify(&mut self, path: &str, status: &str) {
        self.candidates
            .push(json!({"relativePath":path, "status":status}));
    }

    pub(super) fn publish(
        self,
        connection: &Connection,
        observer: &dyn ImportIndexObserver,
        receipt: &Value,
    ) {
        // SQLite changes this connection's data_version only for other connections' commits.
        // Import uses several transactions, so any interleaving invalidates the command preimage.
        if data_version(connection) != Some(self.version) {
            return;
        }
        if let Ok(receipt) = serde_json::to_string_pretty(receipt) {
            observer.observe_bookkeeping(
                json!({"preimage":self.preimage, "candidates":self.candidates}),
                json!({"receipt":receipt + "\n", "mutations":self.mutations}),
            );
        }
    }
}

fn data_version(connection: &Connection) -> Option<i64> {
    connection
        .query_row("PRAGMA data_version", [], |row| row.get(0))
        .ok()
}

fn rows<T>(
    connection: &Connection,
    sql: &str,
    map: impl FnMut(&Row<'_>) -> rusqlite::Result<T>,
) -> Option<Vec<T>> {
    let mut statement = connection.prepare(sql).ok()?;
    let result = statement
        .query_map([], map)
        .ok()?
        .collect::<Result<Vec<_>, _>>()
        .ok()?;
    (result.len() <= MAX_ROWS).then_some(result)
}
