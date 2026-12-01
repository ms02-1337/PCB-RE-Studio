pub mod codec;
pub mod commands;
mod counts;
pub mod import;
pub mod parser;
pub mod search;
pub mod sexpr;
pub mod types;
use crate::project::error::{ProjectError, ProjectResult};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
};
use types::*;
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySource {
    pub id: String,
    pub path: String,
    pub name: String,
    pub diagnostics: Vec<String>,
    #[serde(default)]
    pub variables: HashMap<String, String>,
    /// Marks the app-managed imported-files library, which cannot be
    /// redirected or removed like user-registered sources.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub local: bool,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryEntry {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pin_count: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub symbol_name: Option<String>,
    pub id: String,
    pub name: String,
    pub source_id: String,
    pub kind: String,
    pub path: String,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryJob {
    pub id: String,
    pub status: String,
    pub scanned: usize,
    pub total: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}
#[derive(Default, Clone, Serialize, Deserialize)]
pub struct Registry {
    pub sources: Vec<LibrarySource>,
    pub entries: Vec<LibraryEntry>,
    pub definitions: Vec<ComponentDefinition>,
}
#[derive(Default)]
pub struct LibraryState {
    pub registry: Mutex<Option<Registry>>,
    pub jobs: Arc<Mutex<HashMap<String, LibraryJob>>>,
}
pub fn load(path: &Path) -> ProjectResult<Registry> {
    if !path.exists() {
        return Ok(Registry::default());
    }
    if fs::metadata(path)?.len() > 128 * 1024 * 1024 {
        return Err(sexpr::error("Library registry exceeds size limit."));
    }
    serde_json::from_reader(fs::File::open(path)?).map_err(|e| sexpr::error(&e.to_string()))
}
pub fn save(path: &Path, registry: &Registry) -> ProjectResult<()> {
    let text = serde_json::to_vec(registry).map_err(|e| sexpr::error(&e.to_string()))?;
    if text.len() > 128 * 1024 * 1024 {
        return Err(sexpr::error(
            "Local library registry exceeds 128 MiB; remove unused sources or definitions.",
        ));
    }
    atomic(path, &text)
}
pub fn atomic(path: &Path, bytes: &[u8]) -> ProjectResult<()> {
    let parent = path.parent().ok_or_else(ProjectError::invalid_path)?;
    fs::create_dir_all(parent)?;
    let tmp = parent.join(format!(
        ".pcbre-kicad-{}.tmp",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let result = (|| {
        use std::io::Write;
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map_err(ProjectError::from)
}
pub fn read(path: &Path) -> ProjectResult<String> {
    if fs::metadata(path)?.len() > 64 * 1024 * 1024 {
        return Err(sexpr::error("Library file exceeds 64 MiB."));
    }
    Ok(fs::read_to_string(path)?)
}
/// Stable identity of the app-managed imported-files library.
pub const LOCAL_SOURCE_ID: &str = "pcbre-local-imports";
pub const LOCAL_SOURCE_NAME: &str = "Imported files";
pub const LOCAL_LIBRARY_DIR: &str = "kicad-local";
pub const LOCAL_FOOTPRINT_DIR: &str = "Imported.pretty";
pub const MAX_SYMBOLS_PER_FILE: usize = 10_000;
/// Builds the library entries for one discovered or imported library file.
/// Entry identity depends only on the canonical file path (plus symbol name),
/// so imported entries and a later rescan of the same source never duplicate.
pub fn index_file(source_id: &str, path: &Path, raw: &str) -> ProjectResult<Vec<LibraryEntry>> {
    let metadata = counts::counts(raw).unwrap_or_default();
    let source_path = path.to_string_lossy().into_owned();
    if path.extension().is_some_and(|e| e == "kicad_mod") {
        return Ok(vec![LibraryEntry {
            pin_count: metadata.get("").copied().flatten(),
            id: parser::hash(&source_path),
            symbol_name: None,
            name: format!(
                "{}:{}",
                path.parent()
                    .and_then(Path::file_name)
                    .unwrap_or_default()
                    .to_string_lossy()
                    .trim_end_matches(".pretty"),
                path.file_stem().unwrap_or_default().to_string_lossy()
            ),
            source_id: source_id.into(),
            kind: "footprint".into(),
            path: source_path,
        }]);
    }
    let names = parser::symbol_names(raw)?;
    if names.len() > MAX_SYMBOLS_PER_FILE {
        return Err(sexpr::error("Symbol file exceeds the 10000-symbol limit."));
    }
    Ok(names
        .into_iter()
        .map(|name| LibraryEntry {
            pin_count: metadata.get(&name).copied().flatten(),
            id: parser::hash(&format!("{source_path}::{name}")),
            name: format!(
                "{}:{name}",
                path.file_stem().unwrap_or_default().to_string_lossy()
            ),
            symbol_name: Some(name),
            source_id: source_id.into(),
            kind: "symbol".into(),
            path: source_path.clone(),
        })
        .collect())
}
/// Removes a user-registered source and its entries; the app-managed local
/// imported-files library is protected and rejected here.
pub fn remove_source(registry: &mut Registry, id: &str) -> ProjectResult<()> {
    if registry.sources.iter().any(|s| s.id == id && s.local) {
        return Err(sexpr::error(
            "The imported-files library is managed by the app and cannot be removed.",
        ));
    }
    registry.sources.retain(|s| s.id != id);
    registry.entries.retain(|e| e.source_id != id);
    Ok(())
}
pub fn discover(
    source: &LibrarySource,
    cancel: &impl Fn() -> bool,
) -> ProjectResult<(Vec<PathBuf>, Vec<String>)> {
    let mut files = vec![];
    let mut diagnostics = vec![];
    let base = PathBuf::from(&source.path);
    let install = base.join("share/kicad");
    let mut queue = if install.is_dir() {
        vec![install.join("footprints"), install.join("symbols")]
    } else {
        vec![base]
    };
    let mut visited = std::collections::HashSet::new();
    while let Some(path) = queue.pop() {
        if cancel() {
            break;
        }
        if visited.len() > 100000 {
            return Err(sexpr::error("Library directory limit exceeded."));
        }
        let canonical = match path.canonicalize() {
            Ok(v) => v,
            Err(e) => {
                diagnostics.push(format!("{}: {e}", path.display()));
                continue;
            }
        };
        if !visited.insert(canonical.clone()) {
            continue;
        }
        if canonical.is_dir() {
            let metadata = fs::symlink_metadata(&path)?;
            if metadata.file_type().is_symlink() {
                continue;
            }
            for entry in fs::read_dir(&canonical)? {
                queue.push(entry?.path());
            }
        } else {
            let extension = canonical.extension().and_then(|e| e.to_str()).unwrap_or("");
            if extension == "kicad_mod" || extension == "kicad_sym" {
                files.push(canonical);
            } else if canonical
                .file_name()
                .is_some_and(|n| n == "fp-lib-table" || n == "sym-lib-table")
            {
                let text = read(&canonical)?;
                match sexpr::parse(&text) {
                    Ok(root) => {
                        for lib in root.list().iter().filter(|e| e.tag() == "lib") {
                            if lib.child("disabled").is_some_and(|v| v.val(1) != "no") {
                                continue;
                            }
                            if lib.child("type").is_some_and(|t| t.val(1) != "KiCad") {
                                diagnostics.push(format!(
                                    "Unsupported library provider: {}",
                                    lib.child("name").map_or("", |n| n.val(1))
                                ));
                                continue;
                            }
                            let uri = lib.child("uri").map_or("", |u| u.val(1));
                            let mut resolved = uri.to_string();
                            for (key, value) in &source.variables {
                                resolved = resolved.replace(&format!("${{{key}}}"), value);
                            }
                            for (key, value) in std::env::vars() {
                                resolved = resolved.replace(&format!("${{{key}}}"), &value);
                            }
                            resolved = resolved.replace(
                                "${KIPRJMOD}",
                                &canonical
                                    .parent()
                                    .unwrap_or(Path::new(""))
                                    .to_string_lossy(),
                            );
                            if resolved.contains("${") {
                                diagnostics.push(format!("Unresolved library variable: {uri}"));
                                continue;
                            }
                            let dest = PathBuf::from(resolved);
                            queue.push(if dest.is_absolute() {
                                dest
                            } else {
                                canonical.parent().unwrap_or(Path::new("")).join(dest)
                            });
                        }
                    }
                    Err(e) => diagnostics.push(e.to_string()),
                }
            }
        }
        if files.len() > 100000 {
            return Err(sexpr::error("Library file count limit exceeded."));
        }
    }
    Ok((files, diagnostics))
}
pub fn validate_definition(d: &ComponentDefinition) -> ProjectResult<()> {
    if d.id.is_empty()
        || d.name.trim().is_empty()
        || d.name.len() > 500
        || d.footprint.pads.len() > 10000
    {
        return Err(sexpr::error(
            "Invalid component definition identity or size.",
        ));
    }
    for p in &d.footprint.pads {
        if ![p.x, p.y, p.width, p.height, p.rotation]
            .iter()
            .all(|v| v.is_finite())
            || p.width <= 0.
            || p.height <= 0.
        {
            return Err(sexpr::error("Invalid pad geometry."));
        }
        if !["circle", "rect", "oval", "roundrect", "custom"].contains(&p.shape.as_str()) {
            return Err(sexpr::error("Unsupported electrical pad shape."));
        }
    }
    for p in &d.footprint.pads {
        if let Some(drill) = &p.drill {
            if ![drill.x, drill.y, drill.width, drill.height]
                .iter()
                .all(|n| n.is_finite())
                || drill.width <= 0.
                || drill.height <= 0.
            {
                return Err(sexpr::error("Invalid pad drill."));
            }
        }
        for g in &p.primitives {
            validate_pad_primitive(g)?;
        }
    }
    for g in &d.footprint.graphics {
        validate_graphic(g)?;
    }
    if let Some(s) = &d.symbol {
        if s.units.len() > 1024 {
            return Err(sexpr::error("Symbol unit limit exceeded."));
        }
        for u in &s.units {
            for p in &u.pins {
                if ![p.x, p.y, p.rotation, p.length]
                    .iter()
                    .all(|n| n.is_finite())
                    || p.length < 0.
                {
                    return Err(sexpr::error("Invalid symbol pin geometry."));
                }
            }
            for g in &u.graphics {
                validate_graphic(g)?;
            }
        }
        let pins: std::collections::HashSet<_> = s
            .units
            .iter()
            .flat_map(|u| u.pins.iter().map(|p| p.number.as_str()))
            .collect();
        let pads: std::collections::HashSet<_> =
            d.footprint.pads.iter().map(|p| p.number.as_str()).collect();
        for (pad, pin) in &d.pin_map {
            if pin.is_empty() {
                continue;
            }
            if !pads.contains(pad.as_str()) || !pins.contains(pin.as_str()) {
                return Err(sexpr::error("Pin map refers to missing pad or symbol pin."));
            }
        }
    }
    if let Some(nc_pins) = &d.nc_pins {
        let pads: std::collections::HashSet<_> =
            d.footprint.pads.iter().map(|p| p.number.as_str()).collect();
        for pad in nc_pins {
            if !pads.contains(pad.as_str()) {
                return Err(sexpr::error("NC pin refers to missing pad."));
            }
        }
    }
    Ok(())
}
fn validate_graphic(g: &Graphic) -> ProjectResult<()> {
    if g.points.len() > 100000
        || g.fill_mode
            .is_some_and(|mode| g.fill != (mode != FillMode::None))
        || !g.width.is_finite()
        || g.width < 0.
        || g.points
            .iter()
            .any(|p| !p.x.is_finite() || !p.y.is_finite())
    {
        return Err(sexpr::error("Invalid graphics geometry."));
    }
    Ok(())
}
pub fn validate_pad_primitive(g: &Graphic) -> ProjectResult<()> {
    validate_graphic(g)?;
    if !matches!(g.kind.as_str(), "line" | "circle" | "rect" | "polyline")
        || (g.kind != "line" && !g.fill)
    {
        return Err(sexpr::error("Unsupported electrical custom-pad primitive (curves and unfilled closed primitives are not supported)."));
    }
    Ok(())
}
pub fn validate_pcb(pcb: &crate::project::schema::VisualPcb, errors: &mut Vec<String>) {
    let nets: std::collections::HashSet<_> = pcb.nets.iter().map(|n| n.id.as_str()).collect();
    let mut ids = std::collections::HashSet::new();
    let mut refs = std::collections::HashSet::new();
    for c in &pcb.components {
        if c.id.is_empty()
            || !ids.insert(c.id.as_str())
            || c.reference.trim().is_empty()
            || !refs.insert(c.reference.to_lowercase())
            || !pcb.layers.contains(&c.layer_id)
            || ![c.x, c.y, c.rotation, c.scale]
                .iter()
                .all(|v| v.is_finite())
            || c.scale <= 0.
        {
            errors.push(
                "Invalid electrical component identity, reference, layer or transform".into(),
            );
        }
        if let Err(e) = validate_definition(&c.definition) {
            errors.push(e.to_string());
        }
        // Mirrors TS terminalNumbers: NPTH mounts AND unplated drilled pads
        // (mounting holes without plating) carry no electrical terminal.
        let pads: std::collections::HashSet<_> = c
            .definition
            .footprint
            .pads
            .iter()
            .filter(|p| {
                !p.number.is_empty()
                    && p.pad_type.as_deref() != Some("np_thru_hole")
                    && (p.plated
                        || !p
                            .drill
                            .as_ref()
                            .is_some_and(|d| d.width > 0. || d.height > 0.))
            })
            .map(|p| p.number.as_str())
            .collect();
        let mut terminals = std::collections::HashSet::new();
        for t in &c.terminals {
            if !pads.contains(t.number.as_str())
                || !terminals.insert(t.number.as_str())
                || t.net_id
                    .as_ref()
                    .is_some_and(|n| !nets.contains(n.as_str()))
                || (t.nc == Some(true) && t.net_id.is_some())
            {
                errors.push("Invalid terminal or NC/net assignment".into());
            }
        }
        if terminals != pads {
            errors.push(
                "Every numbered footprint terminal requires an instance terminal record".into(),
            );
        }
    }
    for trace in &pcb.traces {
        for anchor in [&trace.start_pad, &trace.end_pad].into_iter().flatten() {
            if !pcb.components.iter().any(|c| {
                c.id == anchor.component_id
                    && c.terminals.iter().any(|t| t.number == anchor.terminal)
            }) {
                errors.push("Dangling trace pad anchor".into());
            }
        }
    }
    if let Some(s) = &pcb.schematic {
        let mut item_ids = std::collections::HashSet::new();
        for u in &s.units {
            if !item_ids.insert(&u.id)
                || !ids.contains(u.component_id.as_str())
                || ![u.x, u.y, u.rotation].iter().all(|v| v.is_finite())
            {
                errors.push("Invalid schematic unit".into());
            }
            if !pcb.components.iter().any(|c| {
                c.id == u.component_id
                    && c.definition.symbol.as_ref().map_or(u.unit == 1, |symbol| {
                        symbol.units.iter().any(|unit| {
                            unit.unit == u.unit && unit.body_style == u.body_style.unwrap_or(1)
                        })
                    })
            }) {
                errors.push("Schematic unit refers to missing symbol unit/body style".into());
            }
        }
        for w in &s.wires {
            if !item_ids.insert(&w.id)
                || w.points.len() < 2
                || w.points.len() > 100000
                || w.points
                    .iter()
                    .any(|p| !p.x.is_finite() || !p.y.is_finite())
                || w.net_id
                    .as_ref()
                    .is_some_and(|n| !nets.contains(n.as_str()))
            {
                errors.push("Invalid schematic wire".into());
            }
            for a in [&w.start, &w.end]
                .into_iter()
                .flatten()
                .chain(w.connections.iter().flatten())
            {
                if !pcb.components.iter().any(|c| {
                    c.id == a.component_id && c.terminals.iter().any(|t| t.number == a.terminal)
                }) {
                    errors.push("Dangling schematic wire anchor".into());
                }
            }
        }
        for l in &s.labels {
            if !item_ids.insert(&l.id)
                || !l.x.is_finite()
                || !l.y.is_finite()
                || !nets.contains(l.net_id.as_str())
            {
                errors.push("Invalid schematic net label".into());
            }
            if l.anchor.as_ref().is_some_and(|a| {
                !pcb.components.iter().any(|c| {
                    c.id == a.component_id && c.terminals.iter().any(|t| t.number == a.terminal)
                })
            }) {
                errors.push("Dangling schematic label anchor".into());
            }
        }
    }
}
#[cfg(test)]
mod real_tests {
    use super::*;
    #[test]
    fn installed_kicad_fixtures() {
        let root = Path::new("C:/Program Files/KiCad/9.0/share/kicad");
        if !root.exists() {
            return;
        }
        let f =
            read(&root.join("footprints/Resistor_SMD.pretty/R_0603_1608Metric.kicad_mod")).unwrap();
        let f = parser::footprint(&f, "fixture").unwrap();
        assert_eq!(f.pads.len(), 2);
        let d = read(&root.join("symbols/Device.kicad_sym")).unwrap();
        let s = parser::symbol(&d, "R", "fixture").unwrap();
        assert_eq!(s.units[0].pins.len(), 2);
        assert!(s.raw.len() < 10000);
        let logic = read(&root.join("symbols/74xx.kicad_sym")).unwrap();
        let gate = parser::symbol(&logic, "7400", "fixture").unwrap();
        assert_eq!(gate.units.iter().filter(|u| u.body_style == 1).count(), 5);
    }
    #[test]
    fn export_rejects_traversal_before_touching_target() {
        let p = std::env::temp_dir().join("pcbre-unsafe-export.zip");
        assert!(commands::export_files(
            &p,
            vec![commands::ExportFile {
                name: "../oops".into(),
                text: "x".into()
            }]
        )
        .is_err());
    }
    #[test]
    fn serialization_omits_legacy_component_fields() {
        let value = serde_json::json!({"id":"p","name":"PCB","layers":["a"],"images":[]});
        let pcb: crate::project::schema::VisualPcb = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(serde_json::to_value(pcb).unwrap(), value);
    }
}
