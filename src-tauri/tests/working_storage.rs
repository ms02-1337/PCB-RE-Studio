//! Working-format integration and actual save-process interruption tests.
use pcb_re_studio_lib::project::{
    assets::{blob_exists, export_blob, hash_file, read_from_container},
    database::{self, CHUNK_SIZE},
    import_copy, load_doc, save_doc,
    schema::{new_doc, AssetInfo, Board, ProjectDoc},
};
use rusqlite::Connection;
use std::{
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
const NOW: &str = "2026-11-23T00:00:00Z";
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "pcbrew-test-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(path.join("staging")).unwrap();
        Self(path)
    }
    fn path(&self, name: &str) -> PathBuf {
        self.0.join(name)
    }
    fn image(&self, size: usize) -> ProjectDoc {
        let source = self.path("input.bin");
        let mut file = File::create(&source).unwrap();
        let chunk: Vec<u8> = (0..CHUNK_SIZE).map(|n| (n % 251) as u8).collect();
        for _ in 0..size / CHUNK_SIZE {
            file.write_all(&chunk).unwrap();
        }
        file.write_all(&chunk[..size % CHUNK_SIZE]).unwrap();
        drop(file);
        let (hash, size) = hash_file(&source).unwrap();
        fs::rename(source, self.path("staging").join(&hash)).unwrap();
        let mut doc = new_doc("Photo", NOW);
        doc.assets.insert(
            hash.clone(),
            AssetInfo {
                hash: hash.clone(),
                size,
                name: "image.bin".into(),
            },
        );
        doc.boards
            .push(Board::plain("board", "Photo", &hash, 100, 100));
        doc
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
fn save(doc: &mut ProjectDoc, target: &Path, previous: Option<&Path>, f: &Fixture) {
    save_doc(doc, target, previous, &f.path("staging"), NOW).unwrap();
}
fn healthy(path: &Path) {
    let conn = Connection::open(path).unwrap();
    assert_eq!(
        conn.query_row("PRAGMA integrity_check", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "ok"
    );
    assert_eq!(
        conn.query_row("PRAGMA journal_mode", [], |r| r.get::<_, String>(0))
            .unwrap(),
        "delete"
    );
}

#[test]
fn working_round_trip_incremental_save_export_and_compaction() {
    let f = Fixture::new();
    let db = f.path("work.pcbrew");
    let zip = f.path("portable.pcbre");
    let mut doc = f.image(CHUNK_SIZE * 3 + 71);
    let hash = doc.boards[0].asset_hash.clone();
    save(&mut doc, &db, None, &f);
    healthy(&db);
    let before = fs::read(&db).unwrap();
    // Saving an existing asset needs neither the original nor staging.
    fs::remove_file(f.path("staging").join(&hash)).unwrap();
    doc.name = "Changed".into();
    save(&mut doc, &db, Some(&db), &f);
    let after = fs::read(&db).unwrap();
    let changed = before.iter().zip(&after).filter(|(a, b)| a != b).count();
    assert!(changed < 16384, "metadata save changed {changed} bytes");
    assert_eq!(before.len(), after.len());
    assert_eq!(load_doc(&db).unwrap().0, doc);
    assert!(blob_exists(&f.path("staging"), &db, &hash).unwrap());
    let export = f.path("original.bin");
    export_blob(&hash, &export, &f.path("staging"), Some(&db)).unwrap();
    assert_eq!(hash_file(&export).unwrap().0, hash);
    save(&mut doc, &zip, Some(&db), &f);
    assert_eq!(load_doc(&zip).unwrap().0, doc);
    assert_eq!(
        read_from_container(&zip, &hash),
        read_from_container(&db, &hash)
    );
    let imported = f.path("import.pcbrew");
    import_copy(&zip, &imported, &f.path("staging")).unwrap();
    assert_eq!(load_doc(&imported).unwrap().0, doc);
    healthy(&imported);
    assert!(import_copy(&zip, &imported, &f.path("staging")).is_err());
    assert!(import_copy(&db, &db, &f.path("staging")).is_err());
    assert!(import_copy(&db, &f.path("invalid-import.pcbre"), &f.path("staging")).is_err());
    assert!(!f.path("invalid-import.pcbre").exists());
    let old = doc.clone();
    doc.boards.clear();
    save(&mut doc, &db, Some(&db), &f);
    // Retention makes undo/re-add safe after a save removes the reference.
    assert!(blob_exists(&f.path("staging"), &db, &hash).unwrap());
    let copy = f.path("copy.pcbrew");
    save(&mut doc, &copy, Some(&db), &f);
    assert!(blob_exists(&f.path("staging"), &copy, &hash).unwrap());
    let compact = f.path("compact.pcbrew");
    import_copy(&copy, &compact, &f.path("staging")).unwrap();
    assert!(!blob_exists(&f.path("staging"), &compact, &hash).unwrap());
    doc = old;
    save(&mut doc, &db, Some(&db), &f);
    assert_eq!(load_doc(&db).unwrap().0, doc);
}

#[test]
fn integrity_failure_rolls_back_and_preserves_destination() {
    let f = Fixture::new();
    let db = f.path("work.pcbrew");
    let mut old = new_doc("Last good", NOW);
    save(&mut old, &db, None, &f);
    let mut new = f.image(CHUNK_SIZE * 2 + 3);
    let hash = new.boards[0].asset_hash.clone();
    // Correct length but wrong digest, caught after streaming the chunks.
    fs::write(f.path("staging").join(&hash), vec![42; CHUNK_SIZE * 2 + 3]).unwrap();
    assert!(save_doc(&mut new, &db, Some(&db), &f.path("staging"), NOW).is_err());
    assert_eq!(load_doc(&db).unwrap().0, old);
    healthy(&db);
    assert!(!blob_exists(&f.path("staging-missing"), &db, &hash).unwrap());
    let other = f.path("other.pcbrew");
    fs::write(&other, b"preserve me").unwrap();
    assert!(save_doc(&mut new, &other, Some(&db), &f.path("staging"), NOW).is_err());
    assert_eq!(fs::read(&other).unwrap(), b"preserve me");
}

#[test]
fn damaged_chunks_and_future_versions_are_rejected() {
    let f = Fixture::new();
    let db = f.path("work.pcbrew");
    let mut doc = f.image(CHUNK_SIZE + 11);
    save(&mut doc, &db, None, &f);
    let conn = Connection::open(&db).unwrap();
    conn.execute("DELETE FROM chunks WHERE ordinal=1", [])
        .unwrap();
    drop(conn);
    assert!(load_doc(&db).is_err());
    assert!(save_doc(&mut doc, &db, Some(&db), &f.path("staging"), NOW).is_err());
    let conn = Connection::open(&db).unwrap();
    conn.pragma_update(None, "user_version", 999).unwrap();
    drop(conn);
    assert_eq!(
        load_doc(&db).unwrap_err().code,
        "unsupported_storage_version"
    );
}

#[test]
fn working_images_feed_header_tiles_and_html_without_staging() {
    use pcb_re_studio_lib::project::{assets::stage_asset, html_export, image_tiles};
    let f = Fixture::new();
    let png_path = f.path("small.png");
    let mut encoded = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut encoded, 2, 2);
        encoder.set_color(png::ColorType::Rgb);
        encoder.set_depth(png::BitDepth::Eight);
        encoder
            .write_header()
            .unwrap()
            .write_image_data(&[10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110, 120])
            .unwrap();
    }
    fs::write(&png_path, &encoded).unwrap();
    let asset = stage_asset(&png_path, &f.path("staging"), &Default::default()).unwrap();
    let mut doc = new_doc("Image pipeline", NOW);
    doc.assets.insert(asset.hash.clone(), asset.clone());
    doc.boards
        .push(Board::plain("b", "Photo", &asset.hash, 2, 2));
    let db = f.path("image.pcbrew");
    save(&mut doc, &db, None, &f);
    fs::remove_file(f.path("staging").join(&asset.hash)).unwrap();
    fs::remove_file(png_path).unwrap();
    let source = f.path("decoded-source.png");
    export_blob(&asset.hash, &source, &f.path("staging"), Some(&db)).unwrap();
    assert_eq!(image_tiles::info(&source).unwrap().width, 2);
    let root = f.path("tiles");
    image_tiles::prepare(&root, &asset.hash, &source, || false, |_| {}).unwrap();
    assert!(!image_tiles::read_tile(&root, &asset.hash, 0, 0, 0)
        .unwrap()
        .is_empty());
    let html = f.path("export.html");
    html_export::write_html(
        &format!("<img src=\"@@ASSET:{}.png@@\">", asset.hash),
        &html,
        &f.path("staging"),
        Some(&db),
    )
    .unwrap();
    use base64::Engine;
    assert!(fs::read_to_string(html)
        .unwrap()
        .contains(&base64::engine::general_purpose::STANDARD.encode(encoded)));
    assert_eq!(
        export_blob(&asset.hash, &db, &f.path("staging"), Some(&db))
            .unwrap_err()
            .code,
        "same_path"
    );
    healthy(&db);
}

struct Worker(Child);
impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn worker(f: &Fixture, mode: &str) -> Worker {
    Worker(
        Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "--exact", "working_save_worker", "--nocapture"])
            .env("PCBRE_WORKING_TEST_ROOT", &f.0)
            .env("PCBRE_WORKING_TEST_MODE", mode)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    )
}
#[test]
#[ignore = "invoked only by the interruption tests"]
fn working_save_worker() {
    let root = PathBuf::from(std::env::var_os("PCBRE_WORKING_TEST_ROOT").unwrap());
    let doc_bytes = fs::read(root.join("next.json")).unwrap();
    let mut doc: ProjectDoc = serde_json::from_slice(&doc_bytes).unwrap();
    let db = root.join("work.pcbrew");
    save_doc(&mut doc, &db, Some(&db), &root.join("staging"), NOW).unwrap();
    fs::write(root.join("committed"), b"ok").unwrap();
    loop {
        thread::sleep(Duration::from_millis(100));
    }
}
#[test]
fn killed_save_rolls_back_metadata_and_new_images_together() {
    let f = Fixture::new();
    let db = f.path("work.pcbrew");
    let mut old = new_doc("Last good", NOW);
    save(&mut old, &db, None, &f);
    let new = f.image(128 * CHUNK_SIZE);
    fs::write(f.path("next.json"), serde_json::to_vec(&new).unwrap()).unwrap();
    let mut child = worker(&f, "during");
    let start = Instant::now();
    // Cache spill guarantees real uncommitted database writes occurred.
    loop {
        if fs::metadata(&db).unwrap().len() > 8 * 1024 * 1024
            && f.path("work.pcbrew-journal").exists()
        {
            break;
        }
        assert!(start.elapsed() < Duration::from_secs(30));
        assert!(
            !f.path("committed").exists(),
            "save finished before interruption"
        );
        thread::sleep(Duration::from_millis(1));
    }
    child.0.kill().unwrap();
    child.0.wait().unwrap();
    assert_eq!(load_doc(&db).unwrap().0, old);
    healthy(&db);
    assert!(!database::exists(&db, &new.boards[0].asset_hash).unwrap());
}
#[test]
fn killed_process_after_acknowledgement_keeps_committed_revision() {
    let f = Fixture::new();
    let db = f.path("work.pcbrew");
    let mut old = new_doc("Last good", NOW);
    save(&mut old, &db, None, &f);
    let new = f.image(2 * CHUNK_SIZE + 19);
    fs::write(f.path("next.json"), serde_json::to_vec(&new).unwrap()).unwrap();
    let mut child = worker(&f, "after");
    let start = Instant::now();
    while !f.path("committed").exists() {
        assert!(start.elapsed() < Duration::from_secs(30));
        thread::sleep(Duration::from_millis(5));
    }
    child.0.kill().unwrap();
    child.0.wait().unwrap();
    assert_eq!(load_doc(&db).unwrap().0, new);
    healthy(&db);
    let dest = f.path("recovered.bin");
    export_blob(
        &new.boards[0].asset_hash,
        &dest,
        &f.path("empty"),
        Some(&db),
    )
    .unwrap();
    assert_eq!(hash_file(&dest).unwrap().0, new.boards[0].asset_hash);
}

#[test]
#[ignore = "requires an explicitly prepared disposable copy of the user's large project"]
fn benchmark_large_working_copy() {
    use pcb_re_studio_lib::project::{
        container::{source_for, with_blob_reader},
        schema::referenced_hashes,
    };
    use serde_json::json;
    use sha2::{Digest, Sha256};
    let workspace = std::env::current_dir().unwrap().canonicalize().unwrap();
    let workspace = if workspace.ends_with("src-tauri") {
        workspace.parent().unwrap().to_path_buf()
    } else {
        workspace
    };
    let root = workspace
        .join(".tmp-save-benchmark-2026-11-23")
        .canonicalize()
        .unwrap();
    assert!(root.starts_with(&workspace));
    let source = root.join("source.pcbre").canonicalize().unwrap();
    assert!(source.starts_with(&root));
    let source_fingerprint = hash_file(&source).unwrap().0;
    assert_eq!(
        source_fingerprint,
        fs::read_to_string(root.join("source.sha256"))
            .unwrap()
            .trim()
    );
    let target = root.join("incremental.pcbrew");
    let portable = root.join("incremental-export.pcbre");
    let baseline = root.join("archive-baseline.pcbre");
    assert!(
        !target.exists() && !portable.exists() && !baseline.exists(),
        "refusing to replace benchmark files"
    );
    let staging = root.join("empty-staging");
    fs::create_dir_all(&staging).unwrap();
    fs::copy(&source, &baseline).unwrap();
    let (mut archive_doc, _) = load_doc(&baseline).unwrap();
    let mut archive_timings = Vec::new();
    for _ in 0..3 {
        archive_doc
            .visual_editor
            .as_mut()
            .unwrap()
            .pcbs
            .iter_mut()
            .flat_map(|p| &mut p.traces)
            .find(|t| !t.locked.unwrap_or(false) && t.points.len() >= 3)
            .unwrap()
            .points[1]
            .x += 0.125;
        let start = Instant::now();
        save_doc(&mut archive_doc, &baseline, Some(&baseline), &staging, NOW).unwrap();
        archive_timings.push(start.elapsed().as_secs_f64() * 1000.);
    }
    let start = Instant::now();
    import_copy(&source, &target, &staging).unwrap();
    let import_ms = start.elapsed().as_secs_f64() * 1000.;
    let (mut doc, _) = load_doc(&target).unwrap();
    let mut timings = Vec::new();
    for _ in 0..5 {
        let trace = doc
            .visual_editor
            .as_mut()
            .unwrap()
            .pcbs
            .iter_mut()
            .flat_map(|p| &mut p.traces)
            .find(|t| !t.locked.unwrap_or(false) && t.points.len() >= 3)
            .unwrap();
        trace.points[1].x += 0.125;
        let start = Instant::now();
        save_doc(&mut doc, &target, Some(&target), &staging, NOW).unwrap();
        timings.push(start.elapsed().as_secs_f64() * 1000.);
    }
    let start = Instant::now();
    save_doc(&mut doc, &portable, Some(&target), &staging, NOW).unwrap();
    let export_ms = start.elapsed().as_secs_f64() * 1000.;
    let encode = |doc: &ProjectDoc| -> serde_json::Value {
        serde_json::from_str(&pcb_re_studio_lib::kicad::codec::encode(doc).unwrap()).unwrap()
    };
    assert_eq!(encode(&load_doc(&target).unwrap().0), encode(&doc));
    assert_eq!(encode(&load_doc(&portable).unwrap().0), encode(&doc));
    let mut bytes = 0u64;
    let hashes = referenced_hashes(&doc);
    for path in [&target, &portable] {
        for hash in &hashes {
            with_blob_reader(hash, &source_for(path), |reader| {
                let mut digest = Sha256::new();
                let mut buffer = vec![0; CHUNK_SIZE];
                let mut size = 0u64;
                loop {
                    let n = reader.read(&mut buffer)?;
                    if n == 0 {
                        break;
                    }
                    digest.update(&buffer[..n]);
                    size += n as u64;
                }
                assert_eq!(format!("{:x}", digest.finalize()), *hash);
                assert_eq!(size, doc.assets[hash].size);
                bytes += size;
                Ok(())
            })
            .unwrap();
        }
    }
    healthy(&target);
    let report = json!({"source_sha256":source_fingerprint,"source_bytes":fs::metadata(&source).unwrap().len(),"working_bytes":fs::metadata(&target).unwrap().len(),"import_ms":import_ms,"archive_trace_save_ms":archive_timings,"metadata_save_ms":timings,"portable_export_ms":export_ms,"verified_images_per_format":hashes.len(),"verified_image_bytes_both_formats":bytes,"metadata_roundtrip":true,"sqlite_integrity_check":"ok"});
    println!("{report}");
    fs::write(
        root.join("incremental-results.json"),
        serde_json::to_vec_pretty(&report).unwrap(),
    )
    .unwrap();
}
