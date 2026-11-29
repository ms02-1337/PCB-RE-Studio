//! Diagnostic audit of the real save writer. Child processes only touch disposable fixtures.
use pcb_re_studio_lib::project::{
    assets::hash_file,
    container::{read_container, write_container},
    save_doc,
    schema::{new_doc, AssetInfo, Board, ProjectDoc},
};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const NOW: &str = "2026-11-18T00:00:00Z";
const PAYLOAD_SIZE: u64 = 128 * 1024 * 1024;
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let path = std::env::temp_dir().join(format!(
            "pcbre-crash-audit-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
    fn prepare(&self) -> ProjectDoc {
        let staging = self.0.join("staging");
        fs::create_dir_all(&staging).unwrap();
        let source = self.0.join("payload");
        let mut file = File::create(&source).unwrap();
        let chunk = vec![0x5a; 1024 * 1024];
        for _ in 0..128 {
            file.write_all(&chunk).unwrap();
        }
        file.sync_all().unwrap();
        drop(file);
        let (hash, size) = hash_file(&source).unwrap();
        fs::rename(&source, staging.join(&hash)).unwrap();
        let mut doc = new_doc("New complete revision", NOW);
        doc.assets.insert(
            hash.clone(),
            AssetInfo {
                hash: hash.clone(),
                size,
                name: "photo.png".into(),
            },
        );
        doc.boards.push(Board::plain("b", "Photo", &hash, 100, 100));
        fs::write(self.0.join("new.json"), serde_json::to_vec(&doc).unwrap()).unwrap();
        doc
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
struct Worker(Child);
impl Drop for Worker {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
fn spawn(root: &Path, target: &Path) -> Worker {
    Worker(
        Command::new(std::env::current_exe().unwrap())
            .args(["--ignored", "--exact", "crash_writer_worker", "--nocapture"])
            .env("PCBRE_CRASH_AUDIT_ROOT", root)
            .env("PCBRE_CRASH_AUDIT_TARGET", target)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    )
}
fn old_revision(target: &Path) -> Vec<u8> {
    write_container(
        target,
        &serde_json::to_string(&new_doc("Last good revision", NOW)).unwrap(),
        &BTreeMap::new(),
    )
    .unwrap();
    fs::read(target).unwrap()
}
fn verify_new(target: &Path, expected: &ProjectDoc) {
    let (doc, hashes) = read_container(target).unwrap();
    assert_eq!(doc, *expected);
    assert_eq!(hashes.len(), 1);
    let mut zip = zip::ZipArchive::new(File::open(target).unwrap()).unwrap();
    let mut entry = zip.by_name(&format!("blobs/{}", hashes[0])).unwrap();
    let mut digest = Sha256::new();
    let mut bytes = 0u64;
    let mut buffer = vec![0; 1024 * 1024];
    loop {
        let count = entry.read(&mut buffer).unwrap(); // Also verifies ZIP CRC at EOF.
        if count == 0 {
            break;
        }
        digest.update(&buffer[..count]);
        bytes += count as u64;
    }
    assert_eq!(bytes, PAYLOAD_SIZE);
    assert_eq!(format!("{:x}", digest.finalize()), hashes[0]);
}

#[test]
#[ignore = "child-process helper, invoked only by the parent audit tests"]
fn crash_writer_worker() {
    let root = PathBuf::from(std::env::var_os("PCBRE_CRASH_AUDIT_ROOT").unwrap());
    let target = PathBuf::from(std::env::var_os("PCBRE_CRASH_AUDIT_TARGET").unwrap());
    let mut doc: ProjectDoc =
        serde_json::from_slice(&fs::read(root.join("new.json")).unwrap()).unwrap();
    save_doc(&mut doc, &target, Some(&target), &root.join("staging"), NOW).unwrap();
    fs::write(
        target.with_extension("committed"),
        b"save returned successfully",
    )
    .unwrap();
    loop {
        thread::park_timeout(Duration::from_millis(20));
    }
}

#[test]
fn killing_real_writer_mid_archive_preserves_previous_complete_project() {
    run_kill_trials(false);
}

#[test]
fn killing_writer_copying_blobs_from_old_container_preserves_complete_project() {
    run_kill_trials(true);
}

fn run_kill_trials(from_zip: bool) {
    let f = Fixture::new();
    let expected = f.prepare();
    let seed = f.0.join("seed.pcbre");
    if from_zip {
        let mut previous = expected.clone();
        previous.name = "Last good revision".into();
        save_doc(&mut previous, &seed, None, &f.0.join("staging"), NOW).unwrap();
        fs::remove_file(f.0.join("staging").join(&expected.boards[0].asset_hash)).unwrap();
    }
    let mut preserved = 0;
    let mut observed_temp = 0;
    for attempt in 0..8 {
        let target = f.0.join(format!("project-{attempt}.pcbre"));
        let old_bytes = if from_zip {
            fs::copy(&seed, &target).unwrap();
            fs::read(&target).unwrap()
        } else {
            old_revision(&target)
        };
        let mut child = spawn(&f.0, &target);
        let start = Instant::now();
        loop {
            let partial = fs::read_dir(&f.0)
                .unwrap()
                .filter_map(Result::ok)
                .any(|entry| {
                    let name = entry.file_name().to_string_lossy().into_owned();
                    name.starts_with(&format!("project-{attempt}.pcbre."))
                        && name.ends_with(".tmp")
                        && entry.metadata().is_ok_and(|m| m.len() >= 1024 * 1024)
                });
            if partial {
                observed_temp += 1;
                break;
            }
            assert!(
                child.0.try_wait().unwrap().is_none(),
                "writer exited before observation"
            );
            // Scheduling can let a fast writer commit between polling ticks.
            // Kill and verify that complete revision too, rather than treating
            // a missed timing window as archive corruption.
            if target.with_extension("committed").exists() {
                break;
            }
            assert!(
                start.elapsed() < Duration::from_secs(20),
                "writer did not reach mid-write checkpoint"
            );
            thread::sleep(Duration::from_millis(1));
        }
        child.0.kill().unwrap();
        assert!(!child.0.wait().unwrap().success());
        if fs::read(&target).unwrap() == old_bytes {
            preserved += 1;
            assert_eq!(
                read_container(&target).unwrap().0.name,
                "Last good revision"
            );
        } else {
            verify_new(&target, &expected);
        }
    }
    assert!(preserved > 0, "no kill landed before replacement");
    eprintln!("8 forced terminations (from_zip={from_zip}, temporary archive observed={observed_temp}): {preserved} previous revisions preserved; {} complete new revisions", 8 - preserved);
}

#[test]
fn killing_after_save_returns_preserves_complete_new_revision_and_blob_hash() {
    let f = Fixture::new();
    let expected = f.prepare();
    let target = f.0.join("project.pcbre");
    old_revision(&target);
    let mut child = spawn(&f.0, &target);
    let start = Instant::now();
    while !target.with_extension("committed").exists() {
        assert!(
            child.0.try_wait().unwrap().is_none(),
            "writer exited before save returned"
        );
        assert!(start.elapsed() < Duration::from_secs(20));
        thread::sleep(Duration::from_millis(1));
    }
    child.0.kill().unwrap();
    child.0.wait().unwrap();
    verify_new(&target, &expected);
}

#[test]
fn loader_rejects_metadata_referencing_a_missing_blob() {
    let f = Fixture::new();
    let mut doc = new_doc("Incomplete", NOW);
    let hash = "a".repeat(64);
    doc.assets.insert(
        hash.clone(),
        AssetInfo {
            hash: hash.clone(),
            size: 4,
            name: "photo.png".into(),
        },
    );
    doc.boards.push(Board::plain("b", "Photo", &hash, 10, 10));
    let target = f.0.join("incomplete.pcbre");
    write_container(
        &target,
        &serde_json::to_string(&doc).unwrap(),
        &BTreeMap::new(),
    )
    .unwrap();
    assert_eq!(read_container(&target).unwrap_err().code, "missing_blob");
}

#[test]
fn save_rejects_wrong_bytes_under_a_valid_asset_hash() {
    let f = Fixture::new();
    let staging = f.0.join("staging");
    fs::create_dir_all(&staging).unwrap();
    let hash = format!("{:x}", Sha256::digest(b"good"));
    fs::write(staging.join(&hash), b"evil").unwrap();
    let mut doc = new_doc("Unverified", NOW);
    doc.assets.insert(
        hash.clone(),
        AssetInfo {
            hash: hash.clone(),
            size: 4,
            name: "photo.png".into(),
        },
    );
    doc.boards.push(Board::plain("b", "Photo", &hash, 10, 10));
    let target = f.0.join("unverified.pcbre");
    old_revision(&target);
    let before = fs::read(&target).unwrap();
    assert_eq!(
        save_doc(&mut doc, &target, None, &staging, NOW)
            .unwrap_err()
            .code,
        "save_failed"
    );
    assert_eq!(fs::read(&target).unwrap(), before);
}

#[test]
fn corrupt_archive_blob_cannot_be_saved_or_imported_as_a_valid_copy() {
    let f = Fixture::new();
    let hash = format!("{:x}", Sha256::digest(b"good"));
    let mut doc = new_doc("Corrupt source", NOW);
    doc.assets.insert(
        hash.clone(),
        AssetInfo {
            hash: hash.clone(),
            size: 4,
            name: "photo.png".into(),
        },
    );
    doc.boards.push(Board::plain("b", "Photo", &hash, 10, 10));
    let bytes = f.0.join("wrong-bytes");
    fs::write(&bytes, b"evil").unwrap();
    let source = f.0.join("corrupt.pcbre");
    let blobs = BTreeMap::from([(
        hash,
        pcb_re_studio_lib::project::container::BlobSource::StagedFile(bytes),
    )]);
    write_container(&source, &serde_json::to_string(&doc).unwrap(), &blobs).unwrap();
    let destination = f.0.join("copy.pcbre");
    assert!(save_doc(
        &mut doc,
        &destination,
        Some(&source),
        &f.0.join("empty-staging"),
        NOW
    )
    .is_err());
    assert!(!destination.exists());
    assert!(pcb_re_studio_lib::project::container::copy_container(&source, &destination).is_err());
    assert!(!destination.exists());
}
