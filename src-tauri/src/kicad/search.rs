//! Search cached metadata globally, then return only the requested page.
use super::LibraryEntry;
use crate::project::error::{ProjectError, ProjectResult};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;

#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SortBy {
    #[default]
    Name,
    Pins,
}
#[derive(Clone, Copy, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SortDirection {
    #[default]
    Asc,
    Desc,
}
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SearchOptions {
    pub pin_count: Option<usize>,
    pub sort_by: SortBy,
    pub sort_direction: SortDirection,
}
#[derive(Serialize)]
pub struct LibraryPage {
    pub entries: Vec<LibraryEntry>,
    pub total: usize,
}

pub fn search(
    entries: &[LibraryEntry],
    kind: &str,
    query: &str,
    offset: usize,
    limit: usize,
    options: &SearchOptions,
) -> ProjectResult<LibraryPage> {
    if !matches!(kind, "footprint" | "symbol") {
        return Err(ProjectError::invalid_data(&[
            "Unknown library entry kind.".into()
        ]));
    }
    let q = query.to_lowercase();
    let mut matches: Vec<_> = entries
        .iter()
        .filter(|entry| {
            entry.kind == kind
                && entry.name.to_lowercase().contains(&q)
                && options
                    .pin_count
                    .is_none_or(|count| entry.pin_count == Some(count))
        })
        .collect();
    matches.sort_unstable_by(|a, b| {
        let primary = match options.sort_by {
            SortBy::Name => direction(a.name.cmp(&b.name), options.sort_direction),
            SortBy::Pins => match (a.pin_count, b.pin_count) {
                (Some(a), Some(b)) => direction(a.cmp(&b), options.sort_direction),
                (None, None) => Ordering::Equal,
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
            },
        };
        primary
            .then_with(|| a.name.cmp(&b.name))
            .then_with(|| a.source_id.cmp(&b.source_id))
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(LibraryPage {
        total: matches.len(),
        entries: matches
            .into_iter()
            .skip(offset)
            .take(limit.min(500))
            .cloned()
            .collect(),
    })
}
fn direction(value: Ordering, direction: SortDirection) -> Ordering {
    if matches!(direction, SortDirection::Desc) {
        value.reverse()
    } else {
        value
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn entry(id: &str, name: &str, pins: Option<usize>) -> LibraryEntry {
        LibraryEntry {
            id: id.into(),
            name: name.into(),
            pin_count: pins,
            source_id: "source".into(),
            kind: "footprint".into(),
            path: String::new(),
            symbol_name: None,
        }
    }
    #[test]
    fn filtering_and_numeric_sorting_are_global_before_paging() {
        let entries = vec![
            entry("u", "Unknown", None),
            entry("ten", "Z", Some(10)),
            entry("two", "B", Some(2)),
            entry("zero", "Mechanical", Some(0)),
            entry("two-a", "A", Some(2)),
        ];
        let mut options = SearchOptions {
            sort_by: SortBy::Pins,
            ..Default::default()
        };
        assert_eq!(
            search(&entries, "footprint", "", 1, 2, &options)
                .unwrap()
                .entries
                .iter()
                .map(|e| e.id.as_str())
                .collect::<Vec<_>>(),
            ["two-a", "two"]
        );
        options.sort_direction = SortDirection::Desc;
        let page = search(&entries, "footprint", "", 0, 50, &options).unwrap();
        assert_eq!(
            page.entries
                .iter()
                .map(|e| e.id.as_str())
                .collect::<Vec<_>>(),
            ["ten", "two-a", "two", "zero", "u"]
        );
        options.pin_count = Some(2);
        let page = search(&entries, "footprint", "", 1, 50, &options).unwrap();
        assert_eq!(page.total, 2);
        assert_eq!(page.entries[0].id, "two");
        options.pin_count = Some(0);
        assert_eq!(
            search(&entries, "footprint", "", 0, 50, &options)
                .unwrap()
                .entries[0]
                .id,
            "zero"
        );
        assert_eq!(
            search(&entries, "footprint", "missing", 0, 50, &options)
                .unwrap()
                .total,
            0
        );
    }
    #[test]
    fn stable_ties_limits_and_option_validation() {
        let mut entries = vec![entry("b", "Same", Some(1)), entry("a", "Same", Some(1))];
        entries[0].kind = "symbol".into();
        assert_eq!(
            search(&entries, "symbol", "SAME", 0, 50, &SearchOptions::default())
                .unwrap()
                .total,
            1
        );
        entries[0].kind = "footprint".into();
        assert_eq!(
            search(&entries, "footprint", "", 0, 1, &SearchOptions::default())
                .unwrap()
                .entries[0]
                .id,
            "a"
        );
        assert!(search(&entries, "invalid", "", 0, 1, &SearchOptions::default()).is_err());
        assert!(search(
            &entries,
            "footprint",
            "",
            usize::MAX,
            50,
            &SearchOptions::default()
        )
        .unwrap()
        .entries
        .is_empty());
        for json in [
            r#"{"pinCount":-1}"#,
            r#"{"pinCount":1.5}"#,
            r#"{"sortBy":"invalid"}"#,
            r#"{"sortDirection":"invalid"}"#,
        ] {
            assert!(serde_json::from_str::<SearchOptions>(json).is_err());
        }
        let many: Vec<_> = (0..600)
            .map(|i| entry(&i.to_string(), "Same", Some(1)))
            .collect();
        assert_eq!(
            search(
                &many,
                "footprint",
                "",
                0,
                usize::MAX,
                &SearchOptions::default()
            )
            .unwrap()
            .entries
            .len(),
            500
        );
    }
    #[test]
    #[ignore = "read-only measurement against an installed library registry"]
    fn installed_index_paging_measurement() {
        let path = std::path::PathBuf::from(std::env::var_os("APPDATA").unwrap())
            .join("dev.pcbre.studio/kicad-library.json");
        let registry = super::super::load(&path).unwrap();
        let options = SearchOptions {
            sort_by: SortBy::Pins,
            ..Default::default()
        };
        for kind in ["footprint", "symbol"] {
            let start = std::time::Instant::now();
            let page = search(&registry.entries, kind, "", 0, 50, &options).unwrap();
            let elapsed = start.elapsed();
            let full: Vec<_> = registry.entries.iter().filter(|e| e.kind == kind).collect();
            println!("{kind}: {} entries; globally sorted page {:?}; page JSON {} bytes; full metadata JSON {} bytes",page.total,elapsed,serde_json::to_vec(&page).unwrap().len(),serde_json::to_vec(&full).unwrap().len());
        }
    }
}
