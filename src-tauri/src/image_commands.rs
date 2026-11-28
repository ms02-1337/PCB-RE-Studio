//! Bounded image IPC: metadata/progress are JSON; only small encoded tiles cross IPC.
use crate::{
    commands::{open_path, staging_path, ProjectState},
    project::{
        error::{ProjectError, ProjectResult},
        image_tiles::{self, ImageInfo, Progress, Pyramid},
        schema::is_valid_hash,
    },
};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::Write,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tauri::{
    ipc::{Channel, Response},
    Manager,
};

#[derive(Default)]
pub struct ImageState {
    gate: Mutex<()>,
    jobs: Mutex<HashMap<String, Arc<AtomicBool>>>,
}
fn failure(e: impl std::fmt::Display) -> ProjectError {
    ProjectError::with_detail(
        "image_error",
        "The photograph could not be prepared.",
        e.to_string(),
    )
}
fn cache_root(app: &tauri::AppHandle) -> ProjectResult<PathBuf> {
    Ok(app
        .path()
        .app_cache_dir()
        .map_err(failure)?
        .join("image-pyramid-v1"))
}
fn validate_hash(hash: &str) -> ProjectResult<()> {
    if is_valid_hash(hash) {
        Ok(())
    } else {
        Err(failure("Invalid asset hash."))
    }
}
fn check(cancel: &AtomicBool) -> ProjectResult<()> {
    if cancel.load(Ordering::Relaxed) {
        Err(ProjectError::new(
            "cancelled",
            "Photograph preparation was cancelled.",
        ))
    } else {
        Ok(())
    }
}
// Reopened ZIP entries are streamed into a disposable source file, never read into a Vec.
fn source_file(
    app: &tauri::AppHandle,
    open: &Path,
    hash: &str,
    cancel: &AtomicBool,
) -> ProjectResult<(PathBuf, bool)> {
    let staged = staging_path(app)?.join(hash);
    if staged.is_file() {
        return Ok((staged, false));
    }
    let root = cache_root(app)?;
    fs::create_dir_all(&root).map_err(failure)?;
    let source = root.join(format!("{hash}.{}.source", std::process::id()));
    let result = crate::project::container::with_blob_reader(
        hash,
        &crate::project::container::source_for(open),
        |entry| {
            let mut out = File::create(&source).map_err(failure)?;
            let mut buffer = vec![0; 128 * 1024];
            let mut total = 0u64;
            loop {
                check(cancel)?;
                let n = entry.read(&mut buffer).map_err(failure)?;
                if n == 0 {
                    break;
                }
                total += n as u64;
                if total > 8 * 1024 * 1024 * 1024 {
                    return Err(failure("The image source exceeds 8 GiB."));
                }
                out.write_all(&buffer[..n]).map_err(failure)?;
            }
            Ok((source.clone(), true))
        },
    );
    if result.is_err() {
        let _ = fs::remove_file(source);
    }
    result
}

#[tauri::command]
pub async fn asset_image_info(app: tauri::AppHandle, hash: String) -> ProjectResult<ImageInfo> {
    validate_hash(&hash)?;
    let open = open_path(&app.state::<ProjectState>())?;
    tauri::async_runtime::spawn_blocking(move || {
        let root = cache_root(&app)?;
        if let Some(meta) = image_tiles::cached(&root, &hash) {
            return Ok(ImageInfo {
                width: meta.width,
                height: meta.height,
            });
        }
        // Header inspection of an imported asset must not queue behind a
        // different photograph's expensive preparation.
        let staged = staging_path(&app)?.join(&hash);
        if staged.is_file() {
            return image_tiles::info(&staged);
        }
        let state = app.state::<ImageState>();
        let _guard = state.gate.lock().map_err(failure)?;
        let (source, temporary) = source_file(&app, &open, &hash, &AtomicBool::new(false))?;
        let result = image_tiles::info(&source);
        if temporary {
            let _ = fs::remove_file(source);
        }
        result
    })
    .await
    .map_err(failure)?
}

#[tauri::command]
pub async fn asset_exists(app: tauri::AppHandle, hash: String) -> ProjectResult<bool> {
    validate_hash(&hash)?;
    let open = open_path(&app.state::<ProjectState>())?;
    let staged = staging_path(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        crate::project::assets::blob_exists(&staged, &open, &hash)
    })
    .await
    .map_err(failure)?
}

#[tauri::command]
pub async fn asset_prepare_image(
    app: tauri::AppHandle,
    hash: String,
    job_id: String,
    progress: Channel<Progress>,
) -> ProjectResult<Pyramid> {
    validate_hash(&hash)?;
    if job_id.is_empty() || job_id.len() > 64 {
        return Err(failure("Invalid image job."));
    }
    let open = open_path(&app.state::<ProjectState>())?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let state = app.state::<ImageState>();
        let mut jobs = state.jobs.lock().map_err(failure)?;
        if jobs.len() >= 32 || jobs.contains_key(&job_id) {
            return Err(failure("Too many photograph preparation jobs."));
        }
        jobs.insert(job_id.clone(), cancel.clone());
    }
    let worker_app = app.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let state = worker_app.state::<ImageState>();
        let _guard = loop {
            check(&cancel)?;
            match state.gate.try_lock() {
                Ok(guard) => break guard,
                Err(std::sync::TryLockError::WouldBlock) => {
                    std::thread::sleep(Duration::from_millis(25))
                }
                Err(error) => return Err(failure(error)),
            }
        };
        check(&cancel)?;
        if open_path(&worker_app.state::<ProjectState>())? != open {
            return Err(ProjectError::new(
                "project_changed",
                "The open project changed.",
            ));
        }
        let root = cache_root(&worker_app)?;
        if let Some(meta) = image_tiles::cached(&root, &hash) {
            return Ok(meta);
        }
        let _ = progress.send(Progress {
            completed: 0,
            total: 1,
            phase: "reading",
        });
        let (source, temporary) = source_file(&worker_app, &open, &hash, &cancel)?;
        let result = image_tiles::prepare(
            &root,
            &hash,
            &source,
            || cancel.load(Ordering::Relaxed),
            |p| {
                let _ = progress.send(p);
            },
        );
        if temporary {
            let _ = fs::remove_file(source);
        }
        result
    })
    .await
    .map_err(failure)
    .and_then(|r| r);
    app.state::<ImageState>()
        .jobs
        .lock()
        .map_err(failure)?
        .remove(&job_id);
    result
}
#[tauri::command]
pub fn asset_cancel_image(
    state: tauri::State<'_, ImageState>,
    job_id: String,
) -> ProjectResult<()> {
    if let Some(cancel) = state.jobs.lock().map_err(failure)?.get(&job_id) {
        cancel.store(true, Ordering::Relaxed);
    }
    Ok(())
}
#[tauri::command]
pub async fn asset_image_tile(
    app: tauri::AppHandle,
    hash: String,
    level: u32,
    x: u32,
    y: u32,
) -> ProjectResult<Response> {
    validate_hash(&hash)?;
    open_path(&app.state::<ProjectState>())?;
    let root = cache_root(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        Ok(Response::new(image_tiles::read_tile(
            &root, &hash, level, x, y,
        )?))
    })
    .await
    .map_err(failure)?
}
