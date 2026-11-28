use super::*;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::Manager;
pub fn strip_verbatim_prefix(path: &str) -> String {
    if let Some(stripped) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{stripped}")
    } else if let Some(stripped) = path.strip_prefix(r"\\?\") {
        stripped.to_string()
    } else {
        path.to_string()
    }
}

fn registry<T>(
    app: &tauri::AppHandle,
    change: impl FnOnce(&mut Registry) -> ProjectResult<T>,
    write: bool,
) -> ProjectResult<T> {
    let path = app
        .path()
        .app_data_dir()
        .map_err(|e| sexpr::error(&e.to_string()))?
        .join("kicad-library.json");
    let state = app.state::<LibraryState>();
    let mut guard = state
        .registry
        .lock()
        .map_err(|_| sexpr::error("Library state unavailable."))?;
    if guard.is_none() {
        *guard = Some(load(&path)?);
    }
    if write {
        let mut candidate = guard.as_ref().unwrap().clone();
        let result = change(&mut candidate)?;
        save(&path, &candidate)?;
        *guard = Some(candidate);
        Ok(result)
    } else {
        change(guard.as_mut().unwrap())
    }
}
async fn blocking<T: Send + 'static>(
    work: impl FnOnce() -> ProjectResult<T> + Send + 'static,
) -> ProjectResult<T> {
    tauri::async_runtime::spawn_blocking(work)
        .await
        .map_err(|e| sexpr::error(&e.to_string()))?
}
#[tauri::command]
pub async fn kicad_sources(app: tauri::AppHandle) -> ProjectResult<Vec<LibrarySource>> {
    blocking(move || {
        registry(
            &app,
            |r| {
                let mut sources = r.sources.clone();
                for s in &mut sources {
                    s.path = strip_verbatim_prefix(&s.path);
                }
                Ok(sources)
            },
            false,
        )
    })
    .await
}
#[tauri::command]
pub async fn kicad_add_source(
    app: tauri::AppHandle,
    path: String,
    variables: HashMap<String, String>,
) -> ProjectResult<LibrarySource> {
    blocking(move || {
        let p = PathBuf::from(&path);
        if !p.is_absolute() {
            return Err(ProjectError::invalid_path());
        }
        let path = p.canonicalize()?;
        let name = path
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned();
        let path = strip_verbatim_prefix(&path.to_string_lossy());
        let source = LibrarySource {
            id: parser::hash(&path),
            path,
            name,
            diagnostics: vec![],
            variables,
            local: false,
        };
        registry(
            &app,
            |r| {
                r.sources.retain(|s| s.id != source.id);
                r.sources.push(source.clone());
                Ok(source)
            },
            true,
        )
    })
    .await
}
#[tauri::command]
pub async fn kicad_remove_source(app: tauri::AppHandle, id: String) -> ProjectResult<()> {
    blocking(move || registry(&app, |r| remove_source(r, &id), true)).await
}
#[tauri::command]
pub async fn kicad_rescan(app: tauri::AppHandle, source_id: String) -> ProjectResult<LibraryJob> {
    let source = {
        let app = app.clone();
        let source_id = source_id.clone();
        blocking(move || {
            registry(
                &app,
                |r| {
                    r.sources
                        .iter()
                        .find(|s| s.id == source_id)
                        .cloned()
                        .ok_or_else(|| sexpr::error("Unknown library source."))
                },
                false,
            )
        })
        .await?
    };
    let jobs = app.state::<LibraryState>().jobs.clone();
    let job = LibraryJob {
        id: format!(
            "{}-{}",
            source_id,
            parser::hash(&format!("{:?}", std::time::SystemTime::now()))
        ),
        status: "running".into(),
        scanned: 0,
        total: 0,
        error: None,
    };
    {
        let mut all = jobs
            .lock()
            .map_err(|_| sexpr::error("Library state unavailable."))?;
        for j in all.values_mut() {
            if j.id.starts_with(&source_id) && j.status == "running" {
                j.status = "cancelled".into();
            }
        }
        if all.len() > 64 {
            all.retain(|_, j| j.status == "running");
        }
        all.insert(job.id.clone(), job.clone());
    }
    let id = job.id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let cancelled = || {
            jobs.lock()
                .map_or(true, |j| j.get(&id).is_none_or(|j| j.status == "cancelled"))
        };
        let result = (|| {
            let (files, mut diagnostics) = discover(&source, &cancelled)?;
            if let Ok(mut j) = jobs.lock() {
                if let Some(j) = j.get_mut(&id) {
                    j.total = files.len();
                }
            }
            let mut entries = vec![];
            for (i, path) in files.iter().enumerate() {
                if cancelled() {
                    return Ok(());
                }
                match read(path) {
                    Ok(raw) => match index_file(&source.id, path, &raw) {
                        Ok(mut file_entries) => entries.append(&mut file_entries),
                        Err(e) => diagnostics.push(format!("{}: {e}", path.display())),
                    },
                    Err(e) => diagnostics.push(e.to_string()),
                }
                if let Ok(mut j) = jobs.lock() {
                    if let Some(j) = j.get_mut(&id) {
                        j.scanned = i + 1;
                    }
                }
            }
            if cancelled() {
                return Ok(());
            }
            registry(
                &app,
                |r| {
                    if !r.sources.iter().any(|s| s.id == source.id) {
                        return Ok(());
                    }
                    r.entries.retain(|e| e.source_id != source.id);
                    r.entries.extend(entries);
                    if let Some(s) = r.sources.iter_mut().find(|s| s.id == source.id) {
                        s.diagnostics = diagnostics;
                    }
                    Ok(())
                },
                true,
            )
        })();
        if let Ok(mut all) = jobs.lock() {
            if let Some(job) = all.get_mut(&id) {
                if job.status != "cancelled" {
                    match result {
                        Ok(()) => job.status = "done".into(),
                        Err(e) => {
                            job.status = "failed".into();
                            job.error = Some(e.to_string());
                        }
                    }
                }
            }
        }
    });
    Ok(job)
}
#[tauri::command]
pub fn kicad_job(state: tauri::State<'_, LibraryState>, id: String) -> ProjectResult<LibraryJob> {
    state
        .jobs
        .lock()
        .map_err(|_| sexpr::error("Library state unavailable."))?
        .get(&id)
        .cloned()
        .ok_or_else(|| sexpr::error("Unknown library job."))
}
#[tauri::command]
pub fn kicad_cancel(state: tauri::State<'_, LibraryState>, id: String) -> ProjectResult<()> {
    if let Some(job) = state
        .jobs
        .lock()
        .map_err(|_| sexpr::error("Library state unavailable."))?
        .get_mut(&id)
    {
        job.status = "cancelled".into();
    }
    Ok(())
}
#[tauri::command]
pub async fn kicad_search(
    app: tauri::AppHandle,
    kind: String,
    query: String,
    offset: usize,
    limit: usize,
    options: Option<search::SearchOptions>,
) -> ProjectResult<search::LibraryPage> {
    blocking(move || {
        registry(
            &app,
            |r| {
                search::search(
                    &r.entries,
                    &kind,
                    &query,
                    offset,
                    limit,
                    &options.unwrap_or_default(),
                )
            },
            false,
        )
    })
    .await
}
#[tauri::command]
pub async fn kicad_footprint(app: tauri::AppHandle, id: String) -> ProjectResult<Footprint> {
    blocking(move || {
        let entry = registry(
            &app,
            |r| {
                r.entries
                    .iter()
                    .find(|e| e.id == id && e.kind == "footprint")
                    .cloned()
                    .ok_or_else(|| sexpr::error("Unknown footprint."))
            },
            false,
        )?;
        parser::footprint(&read(Path::new(&entry.path))?, &entry.name)
    })
    .await
}
#[tauri::command]
pub async fn kicad_symbol(app: tauri::AppHandle, id: String) -> ProjectResult<Symbol> {
    blocking(move || {
        let entry = registry(
            &app,
            |r| {
                r.entries
                    .iter()
                    .find(|e| e.id == id && e.kind == "symbol")
                    .cloned()
                    .ok_or_else(|| sexpr::error("Unknown symbol."))
            },
            false,
        )?;
        parser::symbol(
            &read(Path::new(&entry.path))?,
            entry.symbol_name.as_deref().unwrap_or(&entry.name),
            &entry.name,
        )
    })
    .await
}
#[tauri::command]
pub async fn kicad_definitions(app: tauri::AppHandle) -> ProjectResult<Vec<ComponentDefinition>> {
    blocking(move || registry(&app, |r| Ok(r.definitions.clone()), false)).await
}
#[tauri::command]
pub async fn kicad_save_definition(
    app: tauri::AppHandle,
    mut definition: ComponentDefinition,
) -> ProjectResult<()> {
    blocking(move || {
        validate_definition(&definition)?;
        let now = unix_millis();
        registry(
            &app,
            |r| {
                // The added date is the library's own bookkeeping: a re-save
                // keeps the original date, an incoming date (carried from a
                // project file) comes next, and a first save stamps now.
                let existing = r
                    .definitions
                    .iter()
                    .find(|d| d.id == definition.id)
                    .and_then(|d| d.created_at);
                definition.created_at = resolve_created_at(existing, definition.created_at, now);
                r.definitions.retain(|d| d.id != definition.id);
                r.definitions.push(definition);
                Ok(())
            },
            true,
        )
    })
    .await
}

/// Resolves the added-date stamp: the library's existing date wins over an
/// incoming date, and a first save falls back to the current time.
fn resolve_created_at(
    existing: Option<u64>,
    incoming: Option<u64>,
    now: Option<u64>,
) -> Option<u64> {
    existing.or(incoming).or(now)
}

fn unix_millis() -> Option<u64> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}
#[tauri::command]
pub async fn kicad_delete_definition(app: tauri::AppHandle, id: String) -> ProjectResult<()> {
    blocking(move || {
        registry(
            &app,
            |r| {
                r.definitions.retain(|d| d.id != id);
                Ok(())
            },
            true,
        )
    })
    .await
}
/// Copies downloaded .kicad_mod/.kicad_sym files into the app-managed local
/// library and indexes them; per-file failures are reported per outcome.
/// `names` optionally carries one user-chosen import name per path.
#[tauri::command]
pub async fn kicad_import_files(
    app: tauri::AppHandle,
    paths: Vec<String>,
    names: Option<Vec<String>>,
) -> ProjectResult<Vec<import::ImportOutcome>> {
    blocking(move || {
        let root = app
            .path()
            .app_data_dir()
            .map_err(|e| sexpr::error(&e.to_string()))?;
        let names = names.unwrap_or_default();
        registry(
            &app,
            |r| import::import_files(&root, r, &paths, &names),
            true,
        )
    })
    .await
}

/// Preview payload for a picked-but-not-yet-imported file: the parsed
/// footprint, or the first symbol plus the total symbol count.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewFile {
    pub footprint: Option<Footprint>,
    pub symbol: Option<Symbol>,
    pub symbol_count: usize,
}

/// Parses one picked library file for the import dialog preview. Reads
/// nothing into the local library and locks no registry state.
#[tauri::command]
pub async fn kicad_preview_import_file(path: String) -> ProjectResult<PreviewFile> {
    blocking(move || {
        let file = PathBuf::from(&path);
        if !file.is_absolute() {
            return Err(ProjectError::invalid_path());
        }
        let file = file
            .canonicalize()
            .map_err(|e| sexpr::error(&format!("Import file is unreadable: {e}")))?;
        if !file.is_file() {
            return Err(sexpr::error("Import path is not a file."));
        }
        let extension = file.extension().and_then(|e| e.to_str()).unwrap_or("");
        if extension != "kicad_mod" && extension != "kicad_sym" {
            return Err(sexpr::error(
                "Only .kicad_mod and .kicad_sym files can be imported.",
            ));
        }
        let raw = read(&file)?;
        if extension == "kicad_mod" {
            return Ok(PreviewFile {
                footprint: Some(parser::footprint(&raw, "preview")?),
                symbol: None,
                symbol_count: 0,
            });
        }
        let names = import::symbol_names_within_limit(&raw)?;
        let symbol = match names.first() {
            Some(name) => Some(parser::symbol(&raw, name, "preview")?),
            None => None,
        };
        Ok(PreviewFile {
            footprint: None,
            symbol,
            symbol_count: names.len(),
        })
    })
    .await
}
#[derive(Deserialize)]
pub struct ExportFile {
    pub name: String,
    pub text: String,
}
pub fn export_files(path: &Path, files: Vec<ExportFile>) -> ProjectResult<()> {
    if !path.is_absolute() {
        return Err(ProjectError::invalid_path());
    }
    if files.len() > 10000 || files.iter().map(|f| f.text.len()).sum::<usize>() > 128 * 1024 * 1024
    {
        return Err(sexpr::error("Export size limit exceeded."));
    }
    let mut names = std::collections::HashSet::new();
    for file in &files {
        if file.name.is_empty()
            || file
                .name
                .split('/')
                .any(|part| part.is_empty() || part == "." || part == "..")
            || file.name.contains('\\')
            || file.name.contains(':')
            || Path::new(&file.name)
                .components()
                .any(|p| !matches!(p, std::path::Component::Normal(_)))
            || !names.insert(&file.name)
        {
            return Err(sexpr::error("Unsafe or duplicate export filename."));
        }
    }
    let mut zip = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
    use std::io::Write;
    for file in files {
        zip.start_file(file.name, zip::write::SimpleFileOptions::default())
            .map_err(|e| sexpr::error(&e.to_string()))?;
        zip.write_all(file.text.as_bytes())?;
    }
    let bytes = zip
        .finish()
        .map_err(|e| sexpr::error(&e.to_string()))?
        .into_inner();
    atomic(path, &bytes)
}
#[tauri::command]
pub async fn kicad_export_files(path: String, files: Vec<ExportFile>) -> ProjectResult<()> {
    blocking(move || export_files(Path::new(&path), files)).await
}
#[tauri::command]
pub async fn kicad_export_text(path: String, text: String) -> ProjectResult<()> {
    blocking(move || {
        let path = PathBuf::from(path);
        if !path.is_absolute() {
            return Err(ProjectError::invalid_path());
        }
        if text.len() > 128 * 1024 * 1024 {
            return Err(sexpr::error("Text export exceeds size limit."));
        }
        atomic(&path, text.as_bytes())
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_strip_verbatim_prefix() {
        assert_eq!(
            strip_verbatim_prefix(r"\\?\C:\Program Files\KiCad\9.0"),
            r"C:\Program Files\KiCad\9.0"
        );
        assert_eq!(
            strip_verbatim_prefix(r"\\?\UNC\server\share\kicad"),
            r"\\server\share\kicad"
        );
        assert_eq!(
            strip_verbatim_prefix(r"C:\Program Files\KiCad\9.0"),
            r"C:\Program Files\KiCad\9.0"
        );
        assert_eq!(
            strip_verbatim_prefix(r"/usr/share/kicad"),
            r"/usr/share/kicad"
        );
    }

    #[test]
    fn save_definition_resolves_added_date() {
        let now = Some(1_700_000_000_000u64);
        // First save: no library entry and no incoming date, so now is stamped.
        assert_eq!(resolve_created_at(None, None, now), now);
        // Re-save: the library's original date beats both incoming and now.
        assert_eq!(resolve_created_at(Some(5), Some(9), now), Some(5));
        // New id carrying a date (e.g. interned from a project file): keep it.
        assert_eq!(resolve_created_at(None, Some(7), now), Some(7));
        // Unavailable clock leaves the date unset rather than failing the save.
        assert_eq!(resolve_created_at(None, None, None), None);
    }
}
