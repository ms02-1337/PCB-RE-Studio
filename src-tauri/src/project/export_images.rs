//! Export-time image optimization for standalone HTML reports: decodes each
//! stored blob, downscales anything longer than the report cap, and
//! re-encodes opaque images as JPEG (quality 82) or alpha-bearing images as
//! PNG so the self-contained report stays small enough to share. Project
//! blobs are never touched - this runs only on the export path, and every
//! failure path returns `None` so the writer falls back to the original
//! bytes: an unusual blob can affect the report's size, never the export.

use image::{DynamicImage, GenericImageView, ImageEncoder, ImageFormat};

/// Longest-side cap (pixels) for images embedded in the report. Larger
/// originals are downscaled; smaller ones are never upscaled.
const MAX_DIMENSION: u32 = 2560;

/// JPEG quality for re-encoded opaque images: photographic board and
/// component shots stay visually indistinguishable at a fraction of the
/// source size.
const JPEG_QUALITY: u8 = 82;

/// One optimized blob ready for inlining as a `data:` URI.
#[derive(Debug, PartialEq)]
pub struct OptimizedImage {
    pub bytes: Vec<u8>,
    pub mime: &'static str,
}

/// Optimizes one blob, or returns `None` to keep the original bytes
/// (undecodable data, or a re-encode that would not shrink the payload).
pub fn optimize(bytes: &[u8]) -> Option<OptimizedImage> {
    let decoded = image::load_from_memory(bytes).ok()?;
    let (width, height) = decoded.dimensions();
    let longest = width.max(height);
    let resized = if longest > MAX_DIMENSION {
        let ratio = MAX_DIMENSION as f64 / longest as f64;
        decoded.resize_exact(
            ((width as f64) * ratio).round().max(1.0) as u32,
            ((height as f64) * ratio).round().max(1.0) as u32,
            image::imageops::FilterType::Lanczos3,
        )
    } else {
        decoded
    };
    let (encoded, mime) = if has_visible_transparency(&resized) {
        (encode_png(&resized)?, "image/png")
    } else {
        (encode_jpeg(&resized)?, "image/jpeg")
    };
    if encoded.len() >= bytes.len() {
        return None;
    }
    Some(OptimizedImage {
        bytes: encoded,
        mime,
    })
}

/// True when any pixel is not fully opaque. A fully opaque alpha channel
/// (typical of clipboard PNG captures) does not count, so those images take
/// the much smaller JPEG path.
fn has_visible_transparency(image: &DynamicImage) -> bool {
    image.color().has_alpha() && image.to_rgba8().pixels().any(|pixel| pixel.0[3] != 255)
}

fn encode_png(image: &DynamicImage) -> Option<Vec<u8>> {
    let mut out = Vec::new();
    image
        .write_to(&mut std::io::Cursor::new(&mut out), ImageFormat::Png)
        .ok()?;
    Some(out)
}

fn encode_jpeg(image: &DynamicImage) -> Option<Vec<u8>> {
    let rgb = image.to_rgb8();
    let (width, height) = rgb.dimensions();
    let mut out = Vec::new();
    image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY)
        .write_image(rgb.as_raw(), width, height, image::ExtendedColorType::Rgb8)
        .ok()?;
    Some(out)
}

#[cfg(test)]
fn test_noisy_rgba(width: u32, height: u32) -> image::RgbaImage {
    use image::{Rgba, RgbaImage};
    let mut image = RgbaImage::new(width, height);
    // xorshift32: deterministic incompressible-looking pixel data, so size
    // assertions never depend on encoder heuristics for flat content.
    let mut seed = 0x9E37_79B9u32;
    for y in 0..height {
        for x in 0..width {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            image.put_pixel(
                x,
                y,
                Rgba([seed as u8, (seed >> 8) as u8, (seed >> 16) as u8, 255]),
            );
        }
    }
    image
}

/// A real, decodable PNG of deterministic noise for writer-level tests.
#[cfg(test)]
pub(crate) fn test_noisy_png(width: u32, height: u32) -> Vec<u8> {
    let mut out = Vec::new();
    DynamicImage::ImageRgba8(test_noisy_rgba(width, height))
        .write_to(&mut std::io::Cursor::new(&mut out), ImageFormat::Png)
        .unwrap();
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::Rgba;

    fn decoded(bytes: &[u8]) -> DynamicImage {
        image::load_from_memory(bytes).unwrap()
    }

    #[test]
    fn downscales_oversized_noise_to_a_smaller_jpeg_within_the_cap() {
        let original = test_noisy_png(3000, 200);
        let optimized = optimize(&original).expect("noise shrinks reliably");
        assert_eq!(optimized.mime, "image/jpeg");
        assert!(optimized.bytes.len() < original.len());
        // round(3000·2560/3000) × round(200·2560/3000) = 2560 × 171.
        assert_eq!(decoded(&optimized.bytes).dimensions(), (2560, 171));
    }

    #[test]
    fn keeps_small_opaque_images_at_their_native_size() {
        let original = test_noisy_png(800, 200);
        let optimized = optimize(&original).expect("noise shrinks reliably");
        assert_eq!(optimized.mime, "image/jpeg");
        assert_eq!(decoded(&optimized.bytes).dimensions(), (800, 200));
        assert!(optimized.bytes.len() < original.len());
    }

    #[test]
    fn classifies_opaque_alpha_channels_but_keeps_real_transparency_png() {
        // The scan: fully opaque alpha does not count as transparency.
        let opaque = DynamicImage::ImageRgba8(test_noisy_rgba(16, 16));
        assert!(!has_visible_transparency(&opaque));
        let mut holed = test_noisy_rgba(16, 16);
        holed.put_pixel(3, 4, Rgba([0, 0, 0, 0]));
        assert!(has_visible_transparency(&DynamicImage::ImageRgba8(holed)));

        // End to end: one transparent pixel keeps the whole image on the PNG
        // path, and transparency survives downscaling.
        let mut sparse = test_noisy_rgba(3000, 200);
        sparse.put_pixel(1, 1, Rgba([0, 0, 0, 0]));
        let original = {
            let mut out = Vec::new();
            DynamicImage::ImageRgba8(sparse)
                .write_to(&mut std::io::Cursor::new(&mut out), ImageFormat::Png)
                .unwrap();
            out
        };
        let optimized = optimize(&original).expect("noise shrinks reliably");
        assert_eq!(optimized.mime, "image/png");
        assert!(optimized.bytes.len() < original.len());
        assert!(decoded(&optimized.bytes)
            .to_rgba8()
            .pixels()
            .any(|pixel| pixel.0[3] != 255));
    }

    #[test]
    fn keeps_originals_when_reencoding_would_not_shrink_or_decode() {
        // A 2×2 PNG is already smaller than any JPEG re-encode of it.
        assert_eq!(optimize(&test_noisy_png(2, 2)), None);
        // Undecodable or empty blobs always keep the original bytes.
        assert_eq!(optimize(b"this is not an image"), None);
        assert_eq!(optimize(&[]), None);
    }
}
