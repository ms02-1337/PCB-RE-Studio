//! Rebuildable, lossless, source-coordinate tile pyramids. No project bytes are changed.
use super::error::{ProjectError, ProjectResult};
use image::ImageEncoder;
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::{BufReader, Read, Seek, SeekFrom},
    path::Path,
};

pub const TILE: u32 = 512;
const MAX_PIXELS: u64 = 2_147_483_648;
const MAX_CACHE_BYTES: u64 = 8 * 1024 * 1024 * 1024;
const MAX_MULTISCAN_WORKING_BYTES: u64 = 1024 * 1024 * 1024;

// Multi-scan JPEGs retain DCT coefficients even when output is read by strip.
// Budget four full-resolution components, MCU padding, pyramid strips and
// decoder overhead. Output scaling does not reduce the coefficient storage.
fn multiscan_working_bytes(width: u32, height: u32) -> u64 {
    let width = u64::from(width);
    let height = u64::from(height);
    (width + 32) * (height + 32) * 8 + width * u64::from(TILE) * 12 + 64 * 1024 * 1024
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageInfo {
    pub width: u32,
    pub height: u32,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pyramid {
    pub width: u32,
    pub height: u32,
    pub tile_size: u32,
    pub levels: u32,
}
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub completed: u32,
    pub total: u32,
    pub phase: &'static str,
}
fn bad(message: impl Into<String>) -> ProjectError {
    ProjectError::with_detail(
        "image_error",
        "The photograph could not be prepared.",
        message,
    )
}
fn io(e: impl std::fmt::Display) -> ProjectError {
    bad(e.to_string())
}
pub fn info(path: &Path) -> ProjectResult<ImageInfo> {
    let reader = image::ImageReader::open(path)
        .map_err(io)?
        .with_guessed_format()
        .map_err(io)?;
    // image's JPEG dimension decoder first reads the entire compressed file.
    // MozJPEG can inspect just the header through the same bounded reader.
    let (width, height) = if reader.format() == Some(image::ImageFormat::Jpeg) {
        jpeg_dimensions(reader.into_inner())?
    } else {
        reader.into_dimensions().map_err(io)?
    };
    if width == 0
        || height == 0
        || width > 65535
        || height > 65535
        || u64::from(width) * u64::from(height) > MAX_PIXELS
    {
        return Err(bad(
            "Images must have positive dimensions, at most 65535 pixels per side and 2 gigapixels.",
        ));
    }
    Ok(ImageInfo { width, height })
}
fn jpeg_dimensions(reader: impl std::io::BufRead) -> ProjectResult<(u32, u32)> {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(
        || -> ProjectResult<(u32, u32)> {
            let decoder = mozjpeg::Decompress::new_reader(reader).map_err(io)?;
            Ok((decoder.width() as u32, decoder.height() as u32))
        },
    ))
    .map_err(|_| bad("Invalid JPEG header."))?
}
pub fn cached(root: &Path, hash: &str) -> Option<Pyramid> {
    if !super::schema::is_valid_hash(hash) {
        return None;
    }
    read_meta(&root.join(hash).join("ready.json"))
}
fn read_meta(path: &Path) -> Option<Pyramid> {
    if fs::metadata(path).ok()?.len() > 4096 {
        return None;
    }
    let meta: Pyramid = serde_json::from_slice(&fs::read(path).ok()?).ok()?;
    if meta.width == 0
        || meta.height == 0
        || meta.width > 65535
        || meta.height > 65535
        || u64::from(meta.width) * u64::from(meta.height) > MAX_PIXELS
        || meta.tile_size != TILE
    {
        return None;
    }
    let mut levels = 1;
    while meta.width.div_ceil(1 << (levels - 1)) > TILE
        || meta.height.div_ceil(1 << (levels - 1)) > TILE
    {
        levels += 1;
    }
    (levels == meta.levels).then_some(meta)
}
pub fn tile_path(
    root: &Path,
    hash: &str,
    level: u32,
    x: u32,
    y: u32,
) -> ProjectResult<std::path::PathBuf> {
    if !super::schema::is_valid_hash(hash) {
        return Err(bad("Invalid image hash."));
    }
    let meta = match cached(root, hash) {
        Some(meta) => meta,
        None => {
            let preview = read_meta(&root.join(format!("{hash}.preview.json")))
                .ok_or_else(|| bad("Prepare this photograph before requesting its tiles."))?;
            if level == preview.levels - 1 && x == 0 && y == 0 {
                return Ok(root.join(format!("{hash}.preview.png")));
            }
            return Err(bad("Full photograph detail is still being prepared."));
        }
    };
    if level >= meta.levels {
        return Err(bad("Invalid image level."));
    }
    let w = meta.width.div_ceil(1 << level);
    let h = meta.height.div_ceil(1 << level);
    if x >= w.div_ceil(TILE) || y >= h.div_ceil(TILE) {
        return Err(bad("Invalid image tile."));
    }
    Ok(root.join(hash).join(format!("{level}-{x}-{y}.png")))
}
pub fn read_tile(root: &Path, hash: &str, level: u32, x: u32, y: u32) -> ProjectResult<Vec<u8>> {
    let path = tile_path(root, hash, level, x, y)?;
    let result = (|| {
        let mut bytes = Vec::new();
        File::open(&path)
            .map_err(io)?
            .take(2 * 1024 * 1024 + 1)
            .read_to_end(&mut bytes)
            .map_err(io)?;
        if bytes.len() > 2 * 1024 * 1024 {
            return Err(bad("Invalid tile size."));
        }
        // Validate encoded chunks without inflating pixels a second time.
        // A partial cache after a crash must be rebuildable with Retry.
        if !valid_png_chunks(&bytes) {
            return Err(bad(
                "The cached tile is incomplete or damaged. Retry to rebuild it.",
            ));
        }
        let dimensions =
            image::ImageReader::with_format(std::io::Cursor::new(&bytes), image::ImageFormat::Png)
                .into_dimensions()
                .map_err(io)?;
        if dimensions.0 == 0 || dimensions.1 == 0 || dimensions.0 > TILE || dimensions.1 > TILE {
            return Err(bad("Invalid tile dimensions."));
        }
        Ok(bytes)
    })();
    if result.is_err() {
        let _ = fs::remove_file(root.join(hash).join("ready.json"));
        let _ = fs::remove_file(root.join(format!("{hash}.preview.json")));
    }
    result
}

fn valid_png_chunks(bytes: &[u8]) -> bool {
    if !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return false;
    }
    let mut offset = 8;
    while offset + 12 <= bytes.len() {
        let length = u32::from_be_bytes(bytes[offset..offset + 4].try_into().unwrap()) as usize;
        let Some(end) = offset.checked_add(length).and_then(|n| n.checked_add(12)) else {
            return false;
        };
        if end > bytes.len() {
            return false;
        }
        let expected = u32::from_be_bytes(bytes[end - 4..end].try_into().unwrap());
        if crc32fast::hash(&bytes[offset + 4..end - 4]) != expected {
            return false;
        }
        if &bytes[offset + 4..offset + 8] == b"IEND" {
            return length == 0 && end == bytes.len();
        }
        offset = end;
    }
    false
}
fn write_tile(
    dir: &Path,
    coordinate: (u32, u32, u32),
    size: (u32, u32),
    pixels: &[u8],
    channels: usize,
    bytes: &mut u64,
) -> ProjectResult<()> {
    let (level, x, y) = coordinate;
    let (w, h) = size;
    let path = dir.join(format!("{level}-{x}-{y}.png"));
    let file = File::create(&path).map_err(io)?;
    image::codecs::png::PngEncoder::new_with_quality(
        file,
        image::codecs::png::CompressionType::Fast,
        image::codecs::png::FilterType::Sub,
    )
    .write_image(
        pixels,
        w,
        h,
        if channels == 3 {
            image::ExtendedColorType::Rgb8
        } else {
            image::ExtendedColorType::Rgba8
        },
    )
    .map_err(io)?;
    *bytes += fs::metadata(path).map_err(io)?.len();
    if *bytes > MAX_CACHE_BYTES {
        return Err(bad(
            "The image tile cache exceeds 8 GiB. Free space and use a smaller image.",
        ));
    }
    Ok(())
}

struct StripLevel {
    width: u32,
    height: u32,
    received: u32,
    pixels: Vec<u8>,
}

struct TileOutput<'a> {
    directory: &'a Path,
    bytes: u64,
    cancelled: &'a dyn Fn() -> bool,
}

fn encode_strip(
    size: (u32, u32),
    origin: (u32, u32),
    pixels: &[u8],
    channels: usize,
    output: &mut TileOutput<'_>,
) -> ProjectResult<()> {
    let (width, rows) = size;
    let (level, first_y) = origin;
    let columns = width.div_ceil(TILE) as usize;
    for column in 0..columns {
        if (output.cancelled)() {
            return Err(ProjectError::new(
                "cancelled",
                "Photograph preparation was cancelled.",
            ));
        }
        let x = column as u32 * TILE;
        let tile_width = (width - x).min(TILE);
        let stride = width as usize * channels;
        let tile_stride = tile_width as usize * channels;
        let mut tile = vec![0; tile_stride * rows as usize];
        for y in 0..rows as usize {
            tile[y * tile_stride..(y + 1) * tile_stride].copy_from_slice(
                &pixels[y * stride + x as usize * channels
                    ..y * stride + (x + tile_width) as usize * channels],
            );
        }
        write_tile(
            output.directory,
            (level, x / TILE, first_y / TILE),
            (tile_width, rows),
            &tile,
            channels,
            &mut output.bytes,
        )?;
    }
    Ok(())
}

fn reduce_strip(width: u32, height: u32, pixels: &[u8], channels: usize) -> ProjectResult<Vec<u8>> {
    // Borrow the strip: no full-image surface or extra input copy.
    let filter = image::imageops::FilterType::Triangle;
    if channels == 3 {
        let input = image::ImageBuffer::<image::Rgb<u8>, _>::from_raw(width, height, pixels)
            .ok_or_else(|| bad("Invalid RGB strip."))?;
        Ok(
            image::imageops::resize(&input, width.div_ceil(2), height.div_ceil(2), filter)
                .into_raw(),
        )
    } else {
        let input = image::ImageBuffer::<image::Rgba<u8>, _>::from_raw(width, height, pixels)
            .ok_or_else(|| bad("Invalid RGBA strip."))?;
        Ok(
            image::imageops::resize(&input, width.div_ceil(2), height.div_ceil(2), filter)
                .into_raw(),
        )
    }
}

/// Each level keeps at most one 512-row strip. Parent pixels flow directly
/// into the next level instead of being reloaded from compressed child files.
fn feed_strips(
    levels: &mut [StripLevel],
    level: u32,
    pixels: &[u8],
    channels: usize,
    output: &mut TileOutput<'_>,
) -> ProjectResult<()> {
    let Some((current, parents)) = levels.split_first_mut() else {
        return Ok(());
    };
    let stride = current.width as usize * channels;
    if !pixels.len().is_multiple_of(stride) {
        return Err(bad("Invalid photograph row length."));
    }
    for row in pixels.chunks_exact(stride) {
        if (output.cancelled)() {
            return Err(ProjectError::new(
                "cancelled",
                "Photograph preparation was cancelled.",
            ));
        }
        if current.received >= current.height {
            return Err(bad("Too many photograph rows."));
        }
        current.pixels.extend_from_slice(row);
        current.received += 1;
        let rows = (current.pixels.len() / stride) as u32;
        if rows != TILE && current.received != current.height {
            continue;
        }
        let first_y = current.received - rows;
        encode_strip(
            (current.width, rows),
            (level, first_y),
            &current.pixels,
            channels,
            output,
        )?;
        if !parents.is_empty() {
            let reduced = reduce_strip(current.width, rows, &current.pixels, channels)?;
            feed_strips(parents, level + 1, &reduced, channels, output)?;
        }
        current.pixels.clear();
    }
    Ok(())
}

/// JPEG baseline detection prevents progressive decoders allocating a full coefficient image.
fn baseline(file: &mut File) -> ProjectResult<bool> {
    file.seek(SeekFrom::Start(2)).map_err(io)?;
    let mut frame_components = None;
    loop {
        let mut byte = [0];
        file.read_exact(&mut byte).map_err(io)?;
        if byte[0] != 0xff {
            continue;
        }
        while byte[0] == 0xff {
            file.read_exact(&mut byte).map_err(io)?;
        }
        if byte[0] == 0xc0 {
            let mut size = [0; 2];
            file.read_exact(&mut size).map_err(io)?;
            let length = u16::from_be_bytes(size);
            if length < 8 {
                return Err(bad("Invalid JPEG frame."));
            }
            let mut frame = [0; 6];
            file.read_exact(&mut frame).map_err(io)?;
            if frame[0] != 8 {
                return Ok(false);
            }
            frame_components = Some(frame[5]);
            file.seek(SeekFrom::Current(i64::from(length - 8)))
                .map_err(io)?;
            continue;
        }
        if matches!(byte[0], 0xc1..=0xc3 | 0xc5..=0xc7 | 0xc9..=0xcb | 0xcd..=0xcf) {
            return Ok(false);
        }
        if byte[0] == 0xda {
            let mut scan = [0; 3];
            file.read_exact(&mut scan).map_err(io)?;
            // Sequential multi-scan JPEGs also require a full coefficient buffer.
            return Ok(frame_components == Some(scan[2]));
        }
        if byte[0] == 0xd9 {
            return Err(bad("JPEG frame header is missing."));
        }
        if byte[0] == 0x01 || (0xd0..=0xd8).contains(&byte[0]) {
            continue;
        }
        let mut size = [0; 2];
        file.read_exact(&mut size).map_err(io)?;
        let length = u16::from_be_bytes(size);
        if length < 2 {
            return Err(bad("Invalid JPEG segment."));
        }
        file.seek(SeekFrom::Current(i64::from(length - 2)))
            .map_err(io)?;
    }
}

/// A first view after one scaled, streaming JPEG pass; no large output surface.
fn jpeg_preview(
    root: &Path,
    hash: &str,
    source: &Path,
    meta: &Pyramid,
    cancelled: &impl Fn() -> bool,
) -> ProjectResult<()> {
    let manifest = root.join(format!("{hash}.preview.json"));
    let target = root.join(format!("{hash}.preview.png"));
    if read_meta(&manifest).is_some() && target.is_file() {
        return Ok(());
    }
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> ProjectResult<()> {
        let mut decoder = mozjpeg::Decompress::new_path(source)
            .map_err(|e| bad(format!("JPEG preview open: {e}")))?;
        decoder.scale(1);
        let mut decoder = decoder.rgb().map_err(io)?;
        let (w, h) = (decoder.width(), decoder.height());
        let factor = 1 << (meta.levels - 1);
        let (pw, ph) = (
            meta.width.div_ceil(factor).min(w as u32),
            meta.height.div_ceil(factor).min(h as u32),
        );
        let mut preview = vec![0; pw as usize * ph as usize * 3];
        let mut row = vec![0u8; w * 3];
        let mut next_y = 0;
        for y in 0..h {
            if cancelled() {
                return Err(ProjectError::new(
                    "cancelled",
                    "Photograph preparation was cancelled.",
                ));
            }
            decoder.read_scanlines_into(&mut row).map_err(io)?;
            if next_y < ph as usize && y >= next_y * h / ph as usize {
                for x in 0..pw as usize {
                    let sx = x * w / pw as usize;
                    preview[(next_y * pw as usize + x) * 3..(next_y * pw as usize + x + 1) * 3]
                        .copy_from_slice(&row[sx * 3..sx * 3 + 3]);
                }
                next_y += 1;
            }
        }
        decoder.finish().map_err(io)?;
        let partial = root.join(format!("{hash}.preview.partial"));
        image::codecs::png::PngEncoder::new(
            File::create(&partial).map_err(|e| bad(format!("JPEG preview create: {e}")))?,
        )
        .write_image(&preview, pw, ph, image::ExtendedColorType::Rgb8)
        .map_err(io)?;
        fs::rename(partial, target).map_err(|e| bad(format!("JPEG preview publish: {e}")))?;
        fs::write(manifest, serde_json::to_vec(meta).map_err(io)?)
            .map_err(|e| bad(format!("JPEG preview metadata: {e}")))?;
        Ok(())
    }))
    .map_err(|_| bad("Invalid JPEG data."))?
}

pub fn prepare(
    root: &Path,
    hash: &str,
    source: &Path,
    cancelled: impl Fn() -> bool,
    progress: impl Fn(Progress),
) -> ProjectResult<Pyramid> {
    if !super::schema::is_valid_hash(hash) {
        return Err(bad("Invalid image hash."));
    }
    if let Some(meta) = cached(root, hash) {
        return Ok(meta);
    }
    let dimensions = info(source)?;
    let mut meta = Pyramid {
        width: dimensions.width,
        height: dimensions.height,
        tile_size: TILE,
        levels: 1,
    };
    while meta.width.div_ceil(1 << (meta.levels - 1)) > TILE
        || meta.height.div_ceil(1 << (meta.levels - 1)) > TILE
    {
        meta.levels += 1;
    }
    fs::create_dir_all(root).map_err(io)?;
    let work = root.join(format!("{hash}.building"));
    if work.exists() {
        fs::remove_dir_all(&work).map_err(io)?;
    }
    fs::create_dir(&work).map_err(io)?;
    let check = || {
        if cancelled() {
            Err(ProjectError::new(
                "cancelled",
                "Photograph preparation was cancelled.",
            ))
        } else {
            Ok(())
        }
    };
    let result = (|| {
        check()?;
        let format = image::ImageReader::open(source)
            .map_err(io)?
            .with_guessed_format()
            .map_err(io)?
            .format();
        let mut output = TileOutput {
            directory: &work,
            bytes: 0,
            cancelled: &cancelled,
        };
        let mut strips: Vec<StripLevel> = Vec::new();
        let w = meta.width as usize;
        let h = meta.height as usize;
        // One horizontal strip, never a whole decoded image. JPEG has 3 channels; PNG expands to RGBA below.
        let mut consume = |y: usize, band: &[u8], channels: usize| -> ProjectResult<()> {
            check()?;
            let bh = (h - y).min(TILE as usize);
            if strips.is_empty() {
                for level in 0..meta.levels {
                    let width = meta.width.div_ceil(1 << level);
                    let height = meta.height.div_ceil(1 << level);
                    strips.push(StripLevel {
                        width,
                        height,
                        received: 0,
                        pixels: Vec::with_capacity(
                            width as usize * height.min(TILE) as usize * channels,
                        ),
                    });
                }
            }
            feed_strips(
                &mut strips,
                0,
                &band[..w * bh * channels],
                channels,
                &mut output,
            )?;
            progress(Progress {
                completed: (y + bh) as u32,
                total: meta.height,
                phase: "decoding",
            });
            Ok(())
        };
        match format {
            Some(image::ImageFormat::Jpeg) => {
                let mut file = File::open(source).map_err(io)?;
                let single_scan = baseline(&mut file)?;
                if !single_scan && multiscan_working_bytes(meta.width, meta.height) > MAX_MULTISCAN_WORKING_BYTES {
                    return Err(bad("This progressive/multi-scan JPEG exceeds the 1 GiB decoder working-memory budget. Export a copy as a single-scan baseline JPEG or non-interlaced PNG to prepare it in strips."));
                }
                // A progressive preview still reads every scan and allocates the
                // full coefficient image. Prepare it once at full resolution.
                if single_scan {
                    jpeg_preview(root,hash,source,&meta,&cancelled)?;
                    progress(Progress {completed:1,total:1,phase:"preview"});
                }
                file.rewind().map_err(io)?;
                std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| -> ProjectResult<()> {
                    let decoder = mozjpeg::Decompress::new_reader(BufReader::new(file)).map_err(io)?;
                    if !single_scan && decoder.components().len() > 4 {
                        return Err(bad("Multi-scan JPEGs with more than four color components are unsupported."));
                    }
                    let mut decoder = decoder.rgb().map_err(io)?;
                    let mut band = vec![0u8; w * TILE as usize * 3];
                    for y in (0..h).step_by(TILE as usize) {
                        check()?; let count = w * (h-y).min(TILE as usize) * 3;
                        if decoder.read_scanlines_into(&mut band[..count]).map_err(io)?.len() != count { return Err(bad("Truncated JPEG pixels.")); }
                        consume(y, &band[..count], 3)?;
                    }
                    decoder.finish().map_err(io)?; Ok(())
                })).map_err(|_| bad("Invalid JPEG data."))??;
            }
            Some(image::ImageFormat::Png) => {
                let mut decoder = png::Decoder::new(BufReader::new(File::open(source).map_err(io)?));
                decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
                let mut reader = decoder.read_info().map_err(io)?;
                if reader.info().interlaced { return Err(bad("Large interlaced PNGs require a non-interlaced PNG export.")); }
                let (color, _) = reader.output_color_type();
                let components = color.samples();
                let mut band = vec![0; w * TILE as usize * 4];
                for y in (0..h).step_by(TILE as usize) {
                    check()?;
                    for row in 0..(h-y).min(TILE as usize) {
                        let data = reader.next_row().map_err(io)?.ok_or_else(|| bad("Truncated PNG pixels."))?;
                        for (x, p) in data.data().chunks_exact(components).enumerate() {
                            let out = &mut band[(row*w+x)*4..(row*w+x+1)*4];
                            match color {
                                png::ColorType::Rgb => out.copy_from_slice(&[p[0],p[1],p[2],255]),
                                png::ColorType::Rgba => out.copy_from_slice(p),
                                png::ColorType::Grayscale => out.copy_from_slice(&[p[0],p[0],p[0],255]),
                                png::ColorType::GrayscaleAlpha => out.copy_from_slice(&[p[0],p[0],p[0],p[1]]),
                                _ => return Err(bad("Unsupported PNG color type.")),
                            }
                        }
                    }
                    consume(y, &band, 4)?;
                }
                reader.finish().map_err(io)?;
            }
            _ => return Err(bad("Large images must be JPEG or non-interlaced PNG. Export this photograph in one of these formats.")),
        }
        if strips.len() != meta.levels as usize
            || strips
                .iter()
                .any(|s| s.received != s.height || !s.pixels.is_empty())
        {
            return Err(bad("The photograph pyramid is incomplete."));
        }
        check()?;
        fs::write(
            work.join("ready.json"),
            serde_json::to_vec(&meta).map_err(io)?,
        )
        .map_err(io)?;
        let target = root.join(hash);
        if target.exists() {
            fs::remove_dir_all(&target).map_err(io)?;
        }
        fs::rename(&work, target).map_err(io)?;
        Ok(meta)
    })();
    if result.is_err() {
        let _ = fs::remove_dir_all(work);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn multiscan_memory_budget_accepts_size2_and_rejects_gigapixel_coefficients() {
        assert!(multiscan_working_bytes(9601, 10979) < MAX_MULTISCAN_WORKING_BYTES);
        assert!(multiscan_working_bytes(27168, 37408) > MAX_MULTISCAN_WORKING_BYTES);
        assert!(multiscan_working_bytes(65535, 65535) > MAX_MULTISCAN_WORKING_BYTES);
    }

    #[test]
    #[ignore = "Set PCB_PROGRESSIVE_JPEG to a local progressive JPEG for full preparation"]
    fn real_progressive_jpeg_prepares_complete_pyramid() {
        let source = std::env::var_os("PCB_PROGRESSIVE_JPEG").expect("PCB_PROGRESSIVE_JPEG");
        let source = Path::new(&source);
        let mut file = File::open(source).unwrap();
        assert!(!baseline(&mut file).unwrap());
        let root = std::env::temp_dir().join(format!("pcbre-progressive-{}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        let hash = "a".repeat(64);
        let result = prepare(
            &root,
            &hash,
            source,
            || false,
            |progress| {
                assert_ne!(progress.phase, "preview");
            },
        );
        if let Ok(meta) = &result {
            assert_eq!((meta.width, meta.height), (9601, 10979));
            assert!(cached(&root, &hash).is_some());
            for level in 0..meta.levels {
                let width = meta.width.div_ceil(1 << level);
                let height = meta.height.div_ceil(1 << level);
                for y in 0..height.div_ceil(TILE) {
                    for x in 0..width.div_ceil(TILE) {
                        let bytes = read_tile(&root, &hash, level, x, y).unwrap();
                        assert!(valid_png_chunks(&bytes));
                    }
                }
            }
        }
        fs::remove_dir_all(&root).unwrap();
        result.unwrap();
    }

    #[test]
    fn jpeg_dimensions_does_not_read_the_compressed_image_payload() {
        struct HeaderBudget<'a> {
            source: &'a [u8],
            remaining: usize,
        }
        impl Read for HeaderBudget<'_> {
            fn read(&mut self, buffer: &mut [u8]) -> std::io::Result<usize> {
                if self.remaining == 0 {
                    return Err(std::io::Error::other("Read beyond JPEG header budget."));
                }
                let count = buffer.len().min(self.remaining);
                let count = self.source.read(&mut buffer[..count])?;
                self.remaining -= count;
                Ok(count)
            }
        }
        let pixels = image::RgbImage::from_fn(128, 128, |x, y| {
            let n = (x + y * 128).wrapping_mul(1103515245).wrapping_add(12345);
            image::Rgb([(n >> 24) as u8, (n >> 16) as u8, (n >> 8) as u8])
        });
        let mut encoded = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut encoded, 95)
            .encode_image(&pixels)
            .unwrap();
        assert!(encoded.len() > 8192);
        let reader = BufReader::with_capacity(
            512,
            HeaderBudget {
                source: &encoded,
                remaining: 4096,
            },
        );
        assert_eq!(jpeg_dimensions(reader).unwrap(), (128, 128));
        assert!(jpeg_dimensions(BufReader::new(&b"invalid jpeg"[..])).is_err());
    }
}
