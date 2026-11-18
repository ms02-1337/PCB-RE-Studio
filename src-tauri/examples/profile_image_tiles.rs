//! Run manually with a photograph path and a disposable cache directory.
use pcb_re_studio_lib::project::{assets::hash_file, image_tiles};
use std::{cell::Cell, path::PathBuf, time::Instant};
fn main() {
    let args: Vec<_> = std::env::args_os().collect();
    assert_eq!(args.len(), 3, "photograph path, cache directory");
    let source = PathBuf::from(&args[1]);
    let root = PathBuf::from(&args[2]);
    let started = Instant::now();
    let (hash, bytes) = hash_file(&source).unwrap();
    let info = image_tiles::info(&source).unwrap();
    eprintln!(
        "{}x{}, {} source bytes, hash {}",
        info.width, info.height, bytes, hash
    );
    let last = Cell::new(0);
    let preview_seconds = Cell::new(None);
    let pyramid = image_tiles::prepare(
        &root,
        &hash,
        &source,
        || false,
        |p| {
            if p.phase == "preview" && preview_seconds.get().is_none() {
                preview_seconds.set(Some(started.elapsed().as_secs_f64()));
            }
            let seconds = started.elapsed().as_secs();
            if seconds >= last.get() + 5 {
                last.set(seconds);
                eprintln!("{}s {} {}/{}", seconds, p.phase, p.completed, p.total);
            }
        },
    )
    .unwrap();
    let seconds = started.elapsed().as_secs_f64();
    let lookup = Instant::now();
    let _ = image_tiles::cached(&root, &hash).unwrap();
    let cached_lookup_us = lookup.elapsed().as_micros();
    let cache_bytes: u64 = std::fs::read_dir(root.join(&hash))
        .unwrap()
        .map(|e| e.unwrap().metadata().unwrap().len())
        .sum();
    println!(
        "{}",
        serde_json::json!({"width":pyramid.width,"height":pyramid.height,"levels":pyramid.levels,"seconds":seconds,"previewSeconds":preview_seconds.get(),"cachedLookupUs":cached_lookup_us,"cacheBytes":cache_bytes,"hash":hash})
    );
}
