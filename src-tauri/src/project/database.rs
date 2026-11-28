//! Incremental working projects. Immutable, bounded asset chunks and the small
//! document snapshot share one durable SQLite transaction. No WAL sidecars.
use super::{
    container::{unique_temp_path, with_blob_reader, BlobSource},
    error::{ProjectError, ProjectResult},
    schema::{
        is_valid_hash, referenced_hashes, validate, ProjectDoc, PROJECT_JSON_CAP, SCHEMA_VERSION,
    },
};
use rusqlite::{params, Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Read},
    path::Path,
    time::Duration,
};

const APPLICATION_ID: i32 = 0x50434257; // PCBW
const VERSION: i32 = 1;
pub const CHUNK_SIZE: usize = 1024 * 1024;
const MAX_ASSET_SIZE: u64 = 8 * 1024 * 1024 * 1024;
const CHUNK_LAYOUT_QUERY: &str = "SELECT count(*),coalesce(sum(size),0),min(ordinal),max(ordinal) FROM chunks INDEXED BY chunks_layout WHERE hash=?1";

fn sql(error: rusqlite::Error) -> ProjectError {
    ProjectError::with_detail(
        "storage_error",
        "The working project could not be accessed.",
        error.to_string(),
    )
}

pub fn has_header(path: &Path) -> bool {
    let mut header = [0; 16];
    File::open(path)
        .and_then(|mut file| file.read_exact(&mut header))
        .is_ok()
        && &header == b"SQLite format 3\0"
}

pub fn working_extension(path: &Path) -> bool {
    path.extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("pcbrew"))
}

fn connect(path: &Path, create: bool) -> ProjectResult<Connection> {
    // Read/write permits SQLite to recover a hot rollback journal after a crash.
    // Never create a missing source as a side effect of reading it.
    let flags = OpenFlags::SQLITE_OPEN_READ_WRITE
        | OpenFlags::SQLITE_OPEN_NO_MUTEX
        | if create {
            OpenFlags::SQLITE_OPEN_CREATE
        } else {
            OpenFlags::empty()
        };
    let conn = Connection::open_with_flags(path, flags).map_err(sql)?;
    conn.busy_timeout(Duration::from_secs(10)).map_err(sql)?;
    conn.execute_batch(
        "PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA cache_size=-8192;",
    )
    .map_err(sql)?;
    if create {
        conn.execute_batch("PRAGMA journal_mode=DELETE; PRAGMA synchronous=EXTRA;")
            .map_err(sql)?;
        conn.pragma_update(None, "application_id", APPLICATION_ID)
            .map_err(sql)?;
        conn.pragma_update(None, "user_version", VERSION)
            .map_err(sql)?;
        conn.execute_batch(
            "CREATE TABLE document (id INTEGER PRIMARY KEY CHECK(id=1), json BLOB NOT NULL);
             CREATE TABLE assets (hash TEXT PRIMARY KEY, size INTEGER NOT NULL CHECK(size>=0)) WITHOUT ROWID;
             CREATE TABLE chunks (hash TEXT NOT NULL REFERENCES assets(hash), ordinal INTEGER NOT NULL,
                 data BLOB NOT NULL CHECK(length(data)<=1048576), size INTEGER NOT NULL CHECK(size=length(data)),
                 PRIMARY KEY(hash,ordinal)) WITHOUT ROWID;
             CREATE INDEX chunks_layout ON chunks(hash,ordinal,size);"
        ).map_err(sql)?;
    } else {
        let id: i32 = conn
            .pragma_query_value(None, "application_id", |row| row.get(0))
            .map_err(sql)?;
        let version: i32 = conn
            .pragma_query_value(None, "user_version", |row| row.get(0))
            .map_err(sql)?;
        if id != APPLICATION_ID || version != VERSION {
            return Err(ProjectError::with_detail(
                "unsupported_storage_version",
                "Unsupported working project format.",
                format!("application {id}, storage version {version}"),
            ));
        }
        // Do not run schema-supplied triggers/views while saving an untrusted file.
        let extra: i64 = conn.query_row(
            "SELECT count(*) FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' AND NOT ((type='table' AND name IN ('document','assets','chunks')) OR (type='index' AND name='chunks_layout'))",
            [], |row| row.get(0)).map_err(sql)?;
        if extra != 0 {
            return Err(ProjectError::corrupt_container(
                "unexpected working-project schema",
            ));
        }
    }
    Ok(conn)
}

fn check_json(json: &[u8]) -> ProjectResult<ProjectDoc> {
    if json.len() > PROJECT_JSON_CAP {
        return Err(ProjectError::corrupt_container("document exceeds 16 MiB"));
    }
    let doc = crate::kicad::codec::decode(json)
        .map_err(|error| ProjectError::corrupt_container(error.to_string()))?;
    if doc.schema_version != SCHEMA_VERSION {
        return Err(ProjectError::unsupported_schema_version(doc.schema_version));
    }
    validate(&doc)?;
    Ok(doc)
}

pub fn read(path: &Path) -> ProjectResult<(ProjectDoc, Vec<String>)> {
    let mut conn = connect(path, false)?;
    let tx = conn.transaction().map_err(sql)?;
    let size: u64 = tx
        .query_row("SELECT length(json) FROM document WHERE id=1", [], |row| {
            row.get(0)
        })
        .map_err(sql)?;
    if size > PROJECT_JSON_CAP as u64 {
        return Err(ProjectError::corrupt_container("document exceeds 16 MiB"));
    }
    let json: Vec<u8> = tx
        .query_row(
            "SELECT substr(CAST(json AS BLOB),1,16777217) FROM document WHERE id=1",
            [],
            |row| row.get(0),
        )
        .map_err(sql)?;
    let doc = check_json(&json)?;
    let hashes = referenced_hashes(&doc);
    for hash in &hashes {
        let size: Option<u64> = tx
            .query_row("SELECT size FROM assets WHERE hash=?1", [hash], |row| {
                row.get(0)
            })
            .optional()
            .map_err(sql)?;
        if size != doc.assets.get(hash).map(|info| info.size) {
            return Err(ProjectError::missing_blob(hash));
        }
        check_chunks(&tx, hash, size.unwrap())?;
    }
    Ok((doc, hashes))
}

fn check_chunks(conn: &Connection, hash: &str, size: u64) -> ProjectResult<()> {
    if size > MAX_ASSET_SIZE {
        return Err(ProjectError::corrupt_container("asset exceeds 8 GiB"));
    }
    let (count, bytes, low, high): (u64, u64, Option<u64>, Option<u64>) = conn
        .query_row(CHUNK_LAYOUT_QUERY, [hash], |row| {
            Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
        })
        .map_err(sql)?;
    let expected = size.div_ceil(CHUNK_SIZE as u64);
    if bytes != size
        || count != expected
        || (expected > 0 && (low != Some(0) || high != Some(expected - 1)))
    {
        return Err(ProjectError::corrupt_container(format!(
            "incomplete asset {hash}"
        )));
    }
    Ok(())
}

pub fn exists(path: &Path, hash: &str) -> ProjectResult<bool> {
    let conn = connect(path, false)?;
    let size: Option<u64> = conn
        .query_row("SELECT size FROM assets WHERE hash=?1", [hash], |row| {
            row.get(0)
        })
        .optional()
        .map_err(sql)?;
    if let Some(size) = size {
        check_chunks(&conn, hash, size)?;
    }
    Ok(size.is_some())
}

pub fn retained_assets(path: &Path) -> ProjectResult<BTreeMap<String, u64>> {
    let conn = connect(path, false)?;
    let mut stmt = conn.prepare("SELECT hash,size FROM assets").map_err(sql)?;
    let entries = stmt
        .query_map([], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, u64>(1)?))
        })
        .map_err(sql)?;
    let mut assets = BTreeMap::new();
    for entry in entries {
        let (hash, size) = entry.map_err(sql)?;
        if !is_valid_hash(&hash) || size > MAX_ASSET_SIZE {
            return Err(ProjectError::corrupt_container("invalid retained asset"));
        }
        assets.insert(hash, size);
    }
    Ok(assets)
}

/// Holds one bounded chunk, never the full original photograph. Chunks are
/// immutable and retained, so a later metadata commit cannot invalidate a reader.
pub struct AssetReader {
    conn: Connection,
    hash: String,
    size: u64,
    position: u64,
    chunk: Vec<u8>,
    ordinal: Option<u64>,
}
impl AssetReader {
    pub fn open(path: &Path, hash: &str) -> ProjectResult<Self> {
        if !is_valid_hash(hash) {
            return Err(ProjectError::missing_blob(hash));
        }
        let conn = connect(path, false)?;
        let size = conn
            .query_row("SELECT size FROM assets WHERE hash=?1", [hash], |row| {
                row.get(0)
            })
            .optional()
            .map_err(sql)?
            .ok_or_else(|| ProjectError::missing_blob(hash))?;
        check_chunks(&conn, hash, size)?;
        Ok(Self {
            conn,
            hash: hash.into(),
            size,
            position: 0,
            chunk: Vec::new(),
            ordinal: None,
        })
    }
}
impl Read for AssetReader {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        if out.is_empty() || self.position == self.size {
            return Ok(0);
        }
        let ordinal = self.position / CHUNK_SIZE as u64;
        if self.ordinal != Some(ordinal) {
            // Bound allocation even if a database was modified outside the app.
            self.chunk = self
                .conn
                .query_row(
                    "SELECT substr(data,1,1048577) FROM chunks WHERE hash=?1 AND ordinal=?2",
                    params![self.hash, ordinal],
                    |row| row.get(0),
                )
                .map_err(io::Error::other)?;
            let expected =
                (self.size - ordinal * CHUNK_SIZE as u64).min(CHUNK_SIZE as u64) as usize;
            if self.chunk.len() != expected {
                return Err(io::Error::other("damaged asset chunk"));
            }
            self.ordinal = Some(ordinal);
        }
        let offset = (self.position % CHUNK_SIZE as u64) as usize;
        let n = out.len().min(self.chunk.len() - offset);
        out[..n].copy_from_slice(&self.chunk[offset..offset + n]);
        self.position += n as u64;
        Ok(n)
    }
}

/// `in_place` is allowed only for the active working project. Save as rebuilds
/// into a sibling temp file; import uses a no-clobber install.
pub fn write(
    target: &Path,
    json: &str,
    blobs: &BTreeMap<String, BlobSource>,
    sizes: &BTreeMap<String, u64>,
    in_place: bool,
    replace: bool,
) -> ProjectResult<u64> {
    if json.len() > PROJECT_JSON_CAP {
        return Err(ProjectError::invalid_data(&[
            "document exceeds 16 MiB".into()
        ]));
    }
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let temp = unique_temp_path(target, parent);
    if !in_place {
        // Reserve atomically before SQLite opens the temp: never reuse or clean
        // up another process's conversion file after a name collision.
        fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&temp)?;
    }
    let path = if in_place { target } else { &temp };
    let result = (|| {
        let mut conn = connect(path, !in_place)?;
        // DELETE + EXTRA: journal, database and journal-directory deletion are
        // synchronized before success. Do not weaken this for faster timings.
        let mode: String = conn
            .pragma_query_value(None, "journal_mode", |row| row.get(0))
            .map_err(sql)?;
        if mode != "delete" {
            return Err(ProjectError::corrupt_container(
                "working project requires DELETE journaling",
            ));
        }
        conn.execute_batch("PRAGMA synchronous=EXTRA;")
            .map_err(sql)?;
        let tx = conn
            .transaction_with_behavior(TransactionBehavior::Immediate)
            .map_err(sql)?;
        for (hash, source) in blobs {
            let expected = sizes[hash];
            if expected > MAX_ASSET_SIZE {
                return Err(ProjectError::save_failed("asset exceeds 8 GiB"));
            }
            let existing: Option<u64> = tx
                .query_row("SELECT size FROM assets WHERE hash=?1", [hash], |row| {
                    row.get(0)
                })
                .optional()
                .map_err(sql)?;
            if let Some(size) = existing {
                if size != expected {
                    return Err(ProjectError::corrupt_container(format!(
                        "asset size mismatch {hash}"
                    )));
                }
                // No asset pages are touched by metadata-only saves.
                check_chunks(&tx, hash, size)?;
                continue;
            }
            tx.execute(
                "INSERT INTO assets(hash,size) VALUES(?1,?2)",
                params![hash, expected],
            )
            .map_err(sql)?;
            let mut insert = tx
                .prepare_cached("INSERT INTO chunks(hash,ordinal,data,size) VALUES(?1,?2,?3,?4)")
                .map_err(sql)?;
            with_blob_reader(hash, source, |reader| {
                let mut buffer = vec![0; CHUNK_SIZE];
                let mut digest = Sha256::new();
                let mut total = 0;
                let mut ordinal = 0;
                loop {
                    let mut used = 0;
                    while used < buffer.len() {
                        let n = reader.read(&mut buffer[used..])?;
                        if n == 0 {
                            break;
                        }
                        used += n;
                    }
                    if used == 0 {
                        break;
                    }
                    total += used as u64;
                    if total > expected {
                        return Err(ProjectError::save_failed(format!(
                            "asset size changed: {hash}"
                        )));
                    }
                    digest.update(&buffer[..used]);
                    insert
                        .execute(params![hash, ordinal, &buffer[..used], used as u64])
                        .map_err(sql)?;
                    ordinal += 1;
                }
                if total != expected || format!("{:x}", digest.finalize()) != *hash {
                    return Err(ProjectError::save_failed(format!(
                        "asset integrity check failed: {hash}"
                    )));
                }
                Ok(())
            })?;
        }
        tx.execute("INSERT INTO document(id,json) VALUES(1,?1) ON CONFLICT(id) DO UPDATE SET json=excluded.json", [json.as_bytes()]).map_err(sql)?;
        tx.commit().map_err(sql)?;
        drop(conn);
        if !in_place {
            read(path)?;
            fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(path)?
                .sync_all()?;
            if replace {
                fs::rename(path, target)?;
            } else {
                fs::hard_link(path, target)?;
                fs::remove_file(path)?;
            }
            #[cfg(unix)]
            File::open(parent)?.sync_all()?;
        }
        Ok(fs::metadata(target)?.len())
    })();
    if !in_place && result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn chunk_validation_uses_a_covering_index_without_image_payloads() {
        let path = std::env::temp_dir().join(format!(
            "pcbrew-plan-{}-{}.db",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let conn = connect(&path, true).unwrap();
        let details: String = conn
            .query_row(
                &format!("EXPLAIN QUERY PLAN {CHUNK_LAYOUT_QUERY}"),
                ["a".repeat(64)],
                |row| row.get(3),
            )
            .unwrap();
        assert!(
            details.contains("COVERING INDEX chunks_layout"),
            "{details}"
        );
        drop(conn);
        fs::remove_file(path).unwrap();
    }
}
