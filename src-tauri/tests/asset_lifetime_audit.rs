//! Staging lifetime regressions plus the remaining container-only clipboard limitation.
use pcb_re_studio_lib::project::{
    assets::{read_from_container, read_staged, stage_asset},
    save_doc,
    schema::{new_doc, Board},
};
use std::{
    collections::HashSet,
    fs,
    path::PathBuf,
    time::{SystemTime, UNIX_EPOCH},
};

struct Fixture {
    root: PathBuf,
}
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "pcbre-lifetime-audit-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        Self { root }
    }
    fn stage(&self, name: &str, bytes: &[u8]) -> pcb_re_studio_lib::project::schema::AssetInfo {
        let source = self.root.join(name);
        fs::write(&source, bytes).unwrap();
        stage_asset(&source, &self.root.join("staging"), &HashSet::new()).unwrap()
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}
const NOW: &str = "2026-11-15T00:00:00Z";

#[test]
fn older_save_snapshot_preserves_newly_staged_image_for_the_next_save() {
    let f = Fixture::new();
    let staging = f.root.join("staging");
    let target = f.root.join("active.pcbre");
    let mut snapshot = new_doc("audit", NOW);
    save_doc(&mut snapshot, &target, None, &staging, NOW).unwrap();
    // The IPC snapshot was taken before paste completed, but its worker has not finished.
    let photo = f.stage("photo.png", b"new image bytes");
    let mut live = snapshot.clone();
    live.assets.insert(photo.hash.clone(), photo.clone());
    live.boards
        .push(Board::plain("b", "photo", &photo.hash, 20, 20));
    save_doc(&mut snapshot, &target, Some(&target), &staging, NOW).unwrap();
    assert!(read_staged(&staging, &photo.hash).is_some());
    assert!(read_from_container(&target, &photo.hash).is_none());
    save_doc(&mut live, &target, Some(&target), &staging, NOW).unwrap();
}

#[test]
fn exporting_older_snapshot_preserves_active_projects_unsaved_image() {
    let f = Fixture::new();
    let staging = f.root.join("staging");
    let target = f.root.join("active.pcbre");
    let mut snapshot = new_doc("audit", NOW);
    save_doc(&mut snapshot, &target, None, &staging, NOW).unwrap();
    let photo = f.stage("photo.png", b"new image bytes");
    let mut live = snapshot.clone();
    live.assets.insert(photo.hash.clone(), photo.clone());
    live.boards
        .push(Board::plain("b", "photo", &photo.hash, 20, 20));
    save_doc(
        &mut snapshot,
        &f.root.join("copy.pcbre"),
        Some(&target),
        &staging,
        NOW,
    )
    .unwrap();
    save_doc(&mut live, &target, Some(&target), &staging, NOW).unwrap();
}

#[test]
fn clipboard_reference_cannot_restore_image_after_last_reference_saved_away() {
    let f = Fixture::new();
    let staging = f.root.join("staging");
    let target = f.root.join("active.pcbre");
    let photo = f.stage("photo.png", b"previously valid image");
    let mut doc = new_doc("audit", NOW);
    doc.assets.insert(photo.hash.clone(), photo.clone());
    doc.boards
        .push(Board::plain("b", "photo", &photo.hash, 20, 20));
    save_doc(&mut doc, &target, None, &staging, NOW).unwrap();
    // A reopened project has only container bytes, unlike newly imported assets.
    fs::remove_file(staging.join(&photo.hash)).unwrap();
    let mut copied_reference = doc.clone();
    doc.boards.clear();
    save_doc(&mut doc, &target, Some(&target), &staging, NOW).unwrap();
    assert_eq!(
        save_doc(&mut copied_reference, &target, Some(&target), &staging, NOW)
            .unwrap_err()
            .code,
        "missing_blob"
    );
}
