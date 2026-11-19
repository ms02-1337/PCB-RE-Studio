# ADR 0014: Gigapixel photographs use native tile pyramids

Status: accepted, 2026-11-18.

The supplied 27168×37408 and 27170×37410 baseline JPEG photographs exceed one gigapixel. A single RGBA decode needs about 3.8 GiB before compressed IPC, bitmap, canvas and GPU copies. Increasing a browser decoding limit is not a viable fix.

Visual import inspects dimensions in Rust. The visual canvas uses its existing bitmap path up to 16 Mi pixels and 8192 pixels per side; larger photographs use a rebuildable pyramid of 512-pixel PNG tiles. Source-level tiles retain decoded pixels losslessly. Original content-addressed assets remain unchanged in the portable project, and all tools retain original-pixel coordinates. No schema migration or extra project blob is required.

JPEG preparation reads scanline strips with MozJPEG, catching C unwinding errors at the Rust boundary. Baseline JPEG and non-interlaced PNG support dimensions up to 65535 per side and 2147483648 pixels total. PNG palette/grayscale/alpha expand to RGBA; 16-bit PNG is displayed at 8 bits. Large progressive JPEG and interlaced PNG report a request to export baseline JPEG/non-interlaced PNG because their usual decoder paths require whole-frame storage. Large WebP/BMP require conversion; small-image bitmap decoding remains available.

JPEG preparation produces a scaled preview before detail preparation completes. Preparations run on the blocking pool, serialize expensive work, report progress through a Tauri Channel, and accept cancellation on hide, deletion, PCB/project switch or disposal. A ready marker is published only after all levels exist. Cancelled partial caches rebuild on retry. ZIP sources stream to a disposable native file, removed afterwards. Only small binary PNG tiles cross IPC.

The cache lives under app cache/image-pyramid-v1, keyed by source SHA-256, outside the project. One pyramid is capped at 8 GiB. There is no global on-disk quota; derivatives persist for reuse and may be removed with the application closed. First preparation costs CPU time and disk space; warm views reuse the cache.

The renderer clips the viewport against the transformed footprint before inverting perspective, selects a level from device-pixel density and source scale, and requests center-first detail. Image groups interleave so overviews load first. A 96 MiB decoded LRU permits four concurrent tile fetch/decode requests. The requested working set must fit the cache to prevent eviction/refetch churn; in-flight decodes add bounded overhead. Stale completions close bitmaps. Tiles reuse existing affine/perspective-mesh transforms, and missing detail uses a coarse tile without double-compositing opacity.

Save still garbage-collects archive entries, but no longer prunes staging from an individual snapshot: an older save can finish while a new photograph imports/prepares. Staging remains until close/delete/startup cleanup. Other lifecycle, clipboard and durability findings from the earlier audits remain separate work.

Validation covers lossless/alpha edge tiles, JPEG scanlines, cancellation/preview publication, source preservation, invalid metadata/coordinates, viewport transforms, cache bounds/concurrency/stale completions, the import boundary, supplied-image profiling and existing checks. Live frame rate is a separate measurement from preparation throughput.

The Issues browser uses a native `asset_exists` availability probe instead of reading whole original assets. Large sequential multi-scan JPEGs also require conversion to single-scan baseline JPEG so the decoder cannot allocate a full-image coefficient buffer. Small imports retain their browser bitmap dimension check to preserve existing orientation behavior.

Tile reads verify PNG chunk CRCs and bounded header dimensions without inflating pixels twice. Missing/truncated/damaged tiles invalidate the ready/preview markers so Retry rebuilds derivatives from the original, including after interrupted cache writes.

Preparation now builds all zoom levels directly from decoded strips. Each level accumulates at most 512 rows, writes its tiles and feeds a reduced strip into the next level. It no longer rereads and decodes generated child PNGs. JPEG levels retain RGB rather than expanding to RGBA. JPEG dimension inspection also uses MozJPEG's buffered header reader, avoiding the image crate's whole-file compressed input allocation. Full-resolution pixels, the cache format, existing valid caches and original project assets are preserved. Progress during decoding includes this integrated pyramid work; no separate pyramid pass follows. See the [preparation performance review](../reviews/2026-11-19-image-preparation-performance.md) for measurements and validation.
