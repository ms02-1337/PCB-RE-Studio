use pcb_re_studio_lib::project::{
    assets::hash_file,
    image_tiles::{self, TILE},
};
use std::{
    fs,
    time::{SystemTime, UNIX_EPOCH},
};
struct Fixture(std::path::PathBuf);
impl Fixture {
    fn new() -> Self {
        let root = std::env::temp_dir().join(format!(
            "pcbre-tiles-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        Self(root)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn odd_png_dimensions_transparency_and_last_pixels_survive_lossless_tiles() {
    let f = Fixture::new();
    let source = f.0.join("source.png");
    let pixels = image::RgbaImage::from_fn(1027, 517, |x, y| {
        image::Rgba([
            (x % 251) as u8,
            (y % 251) as u8,
            31,
            if x % 2 == 0 { 128 } else { 255 },
        ])
    });
    pixels.save(&source).unwrap();
    let (hash, _) = hash_file(&source).unwrap();
    let root = f.0.join("tiles");
    let meta = image_tiles::prepare(&root, &hash, &source, || false, |_| {}).unwrap();
    assert_eq!(
        (meta.width, meta.height, meta.tile_size, meta.levels),
        (1027, 517, TILE, 3)
    );
    let last = image::open(image_tiles::tile_path(&root, &hash, 0, 2, 1).unwrap())
        .unwrap()
        .to_rgba8();
    assert_eq!(last.dimensions(), (3, 5));
    assert_eq!(last.get_pixel(2, 4), pixels.get_pixel(1026, 516));
    for y in 0..pixels.height().div_ceil(TILE) {
        for x in 0..pixels.width().div_ceil(TILE) {
            let tile = image::open(image_tiles::tile_path(&root, &hash, 0, x, y).unwrap())
                .unwrap()
                .to_rgba8();
            let expected =
                image::imageops::crop_imm(&pixels, x * TILE, y * TILE, tile.width(), tile.height())
                    .to_image();
            assert_eq!(tile, expected);
        }
    }
    let overview = image::open(image_tiles::tile_path(&root, &hash, 2, 0, 0).unwrap()).unwrap();
    assert_eq!((overview.width(), overview.height()), (257, 130));
    assert!(image_tiles::tile_path(&root, &hash, 0, 3, 0).is_err());
    assert!(image_tiles::tile_path(&root, &hash, 32, 0, 0).is_err());
    assert!(image_tiles::cached(&root, &hash).is_some());
    let path = image_tiles::tile_path(&root, &hash, 0, 0, 0).unwrap();
    let mut damaged = fs::read(&path).unwrap();
    let idat = damaged
        .windows(4)
        .position(|chunk| chunk == b"IDAT")
        .unwrap();
    damaged[idat + 4] ^= 1;
    fs::write(&path, damaged).unwrap();
    assert!(image_tiles::read_tile(&root, &hash, 0, 0, 0).is_err());
    assert!(image_tiles::cached(&root, &hash).is_none());
    image_tiles::prepare(&root, &hash, &source, || false, |_| {}).unwrap();
    assert!(image_tiles::read_tile(&root, &hash, 0, 0, 0).is_ok());
}
#[test]
fn jpeg_rows_are_tiled_and_cancelled_work_never_becomes_ready() {
    let f = Fixture::new();
    let source = f.0.join("source.jpg");
    let pixels = image::RgbImage::from_fn(1101, 701, |x, y| {
        image::Rgb([(x % 251) as u8, (y % 251) as u8, 77])
    });
    pixels.save(&source).unwrap();
    let (hash, _) = hash_file(&source).unwrap();
    let root = f.0.join("tiles");
    assert_eq!(
        image_tiles::prepare(&root, &hash, &source, || true, |_| {})
            .unwrap_err()
            .code,
        "cancelled"
    );
    assert!(image_tiles::cached(&root, &hash).is_none());
    image_tiles::prepare(&root, &hash, &source, || false, |_| {}).unwrap();
    let original = image::open(&source).unwrap().to_rgb8();
    let first = image::open(image_tiles::tile_path(&root, &hash, 0, 0, 0).unwrap())
        .unwrap()
        .to_rgb8();
    // Two decoders can differ slightly in chroma rounding, but tiles add no further loss.
    for (x, y) in [(0, 0), (200, 300), (511, 511)] {
        for c in 0..3 {
            assert!(first.get_pixel(x, y)[c].abs_diff(original.get_pixel(x, y)[c]) <= 3);
        }
    }
    assert!(image_tiles::tile_path(&root, "../../bad", 0, 0, 0).is_err());
}

#[test]
fn preview_is_available_before_detail_and_cancellation_can_resume() {
    let f = Fixture::new();
    let source = f.0.join("preview.jpg");
    image::RgbImage::from_pixel(1101, 701, image::Rgb([31, 91, 177]))
        .save(&source)
        .unwrap();
    let (hash, _) = hash_file(&source).unwrap();
    let root = f.0.join("tiles");
    let cancelled = std::cell::Cell::new(false);
    let result = image_tiles::prepare(
        &root,
        &hash,
        &source,
        || cancelled.get(),
        |p| {
            if p.phase == "preview" {
                assert!(image_tiles::cached(&root, &hash).is_none());
                let bytes = image_tiles::read_tile(&root, &hash, 2, 0, 0).unwrap();
                assert!(!bytes.is_empty());
                cancelled.set(true);
            }
        },
    );
    assert_eq!(result.unwrap_err().code, "cancelled");
    assert!(image_tiles::cached(&root, &hash).is_none());
    image_tiles::prepare(&root, &hash, &source, || false, |_| {}).unwrap();
    assert_eq!(hash_file(&source).unwrap().0, hash);
    fs::write(
        root.join(&hash).join("ready.json"),
        b"{\"width\":100,\"height\":100,\"tileSize\":512,\"levels\":99}",
    )
    .unwrap();
    assert!(image_tiles::cached(&root, &hash).is_none());
}

#[test]
fn availability_probe_checks_staging_and_container_without_decoding() {
    use pcb_re_studio_lib::project::{
        assets::{blob_exists, stage_asset},
        save_doc,
        schema::{new_doc, Board},
    };
    let f = Fixture::new();
    let source = f.0.join("source.bin");
    fs::write(&source, b"opaque asset bytes, not an image").unwrap();
    let staging = f.0.join("staging");
    let target = f.0.join("project.pcbre");
    let asset = stage_asset(&source, &staging, &std::collections::HashSet::new()).unwrap();
    assert!(blob_exists(&staging, &target, &asset.hash).unwrap());
    let mut doc = new_doc("Probe", "2026-11-18T00:00:00Z");
    doc.assets.insert(asset.hash.clone(), asset.clone());
    doc.boards
        .push(Board::plain("b", "Photo", &asset.hash, 10, 10));
    save_doc(&mut doc, &target, None, &staging, "2026-11-18T00:00:00Z").unwrap();
    fs::remove_file(staging.join(&asset.hash)).unwrap();
    assert!(blob_exists(&staging, &target, &asset.hash).unwrap());
    assert!(!blob_exists(&staging, &target, &"e".repeat(64)).unwrap());
    assert!(blob_exists(&staging, &target, "../bad").is_err());
}

#[test]
fn streaming_pyramid_flushes_odd_strips_at_every_level_and_recovers_after_cancellation() {
    let f = Fixture::new();
    let source = f.0.join("strips.png");
    image::RgbaImage::from_pixel(1027, 1201, image::Rgba([41, 80, 120, 177]))
        .save(&source)
        .unwrap();
    let (hash, _) = hash_file(&source).unwrap();
    let root = f.0.join("tiles");
    let cancelled = std::cell::Cell::new(false);
    let result = image_tiles::prepare(
        &root,
        &hash,
        &source,
        || cancelled.get(),
        |p| {
            if p.phase == "decoding" && p.completed >= 512 {
                cancelled.set(true);
            }
        },
    );
    assert_eq!(result.unwrap_err().code, "cancelled");
    assert!(image_tiles::cached(&root, &hash).is_none());
    assert!(!root.join(format!("{hash}.building")).exists());
    let meta = image_tiles::prepare(&root, &hash, &source, || false, |_| {}).unwrap();
    let reused = image_tiles::prepare(
        &root,
        &hash,
        &f.0.join("unavailable-source.png"),
        || false,
        |_| panic!("A ready cache must not prepare the source again."),
    )
    .unwrap();
    assert_eq!((reused.width, reused.height), (meta.width, meta.height));
    for level in 0..meta.levels {
        let w = meta.width.div_ceil(1 << level);
        let h = meta.height.div_ceil(1 << level);
        for y in 0..h.div_ceil(TILE) {
            for x in 0..w.div_ceil(TILE) {
                let bytes = image_tiles::read_tile(&root, &hash, level, x, y).unwrap();
                let tile = image::load_from_memory(&bytes).unwrap().to_rgba8();
                assert_eq!(
                    tile.dimensions(),
                    ((w - x * TILE).min(TILE), (h - y * TILE).min(TILE))
                );
                for pixel in tile.pixels() {
                    for (actual, expected) in pixel.0.into_iter().zip([41, 80, 120, 177]) {
                        assert!(actual.abs_diff(expected) <= 1);
                    }
                }
            }
        }
    }
}
