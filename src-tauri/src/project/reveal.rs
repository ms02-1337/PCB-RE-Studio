//! Reveals a file in the operating system's file manager: Explorer selects
//! the file on Windows, Finder reveals it on macOS, and Linux file managers
//! open the containing folder (no cross-desktop selection standard exists).
//! Only the validated absolute path is used; no bytes cross IPC and no
//! project state changes — a read-only system convenience for exported files.

use std::path::Path;
use std::process::Command;

use crate::project::error::{ProjectError, ProjectResult};

/// Validates that `path` names an existing local file and asks the OS file
/// manager to show it. Missing targets surface as `not_found` so a stale
/// "Show in folder" click reports honestly instead of opening nothing.
pub fn reveal_in_file_manager(path: &Path) -> ProjectResult<()> {
    if path.as_os_str().is_empty() {
        return Err(ProjectError::new(
            "invalid_path",
            "The file path must be absolute.",
        ));
    }
    let resolved = std::fs::canonicalize(path).map_err(|error| {
        ProjectError::with_detail(
            "not_found",
            "The exported file no longer exists.",
            error.to_string(),
        )
    })?;
    spawn_reveal(&resolved)
}

/// Platform dispatch. Windows Explorer returns a nonzero exit code even on
/// successful `/select` invocations (a long-standing shell quirk), so only
/// the spawn itself is trusted there; the Unix helpers report real status.
#[cfg(target_os = "windows")]
fn spawn_reveal(path: &Path) -> ProjectResult<()> {
    Command::new("explorer")
        .arg(format!("/select,{}", path.display()))
        .spawn()
        .map(|_| ())
        .map_err(|error| reveal_failed(error.to_string()))
}

#[cfg(target_os = "macos")]
fn spawn_reveal(path: &Path) -> ProjectResult<()> {
    Command::new("open")
        .arg("-R")
        .arg(path)
        .status()
        .and_then(|status| {
            if status.success() {
                Ok(())
            } else {
                Err(std::io::Error::other(format!(
                    "open -R exited with {status}"
                )))
            }
        })
        .map_err(|error| reveal_failed(error.to_string()))
}

/// No desktop-independent "select this file" protocol exists on Linux, so
/// the containing folder opens instead.
#[cfg(all(unix, not(target_os = "macos")))]
fn spawn_reveal(path: &Path) -> ProjectResult<()> {
    let folder = path.parent().unwrap_or(path);
    Command::new("xdg-open")
        .arg(folder)
        .status()
        .and_then(|status| {
            if status.success() {
                Ok(())
            } else {
                Err(std::io::Error::other(format!(
                    "xdg-open exited with {status}"
                )))
            }
        })
        .map_err(|error| reveal_failed(error.to_string()))
}

fn reveal_failed(error: impl Into<String>) -> ProjectError {
    ProjectError::with_detail(
        "reveal_failed",
        "The file location could not be opened.",
        error.into(),
    )
}

#[cfg(test)]
mod tests {
    use super::reveal_in_file_manager;

    #[test]
    fn rejects_empty_paths() {
        let error = reveal_in_file_manager(std::path::Path::new("")).unwrap_err();
        assert_eq!(error.code, "invalid_path");
    }

    #[test]
    fn missing_files_report_not_found() {
        // A path with a NUL byte can never exist on any supported host, so
        // canonicalization fails before any process spawns.
        let error = reveal_in_file_manager(std::path::Path::new("C:\\definitely\\missing\0.html"))
            .unwrap_err();
        assert_eq!(error.code, "not_found");
        assert!(error.detail.is_some());
    }
}
