use crate::project::schema::Point;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FillMode {
    None,
    Outline,
    Background,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Graphic {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font_size: Option<FontSize>,
    pub kind: String,
    pub points: Vec<Point>,
    pub width: f64,
    pub fill: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fill_mode: Option<FillMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub layer: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Drill {
    pub width: f64,
    pub height: f64,
    pub x: f64,
    pub y: f64,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pad {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<String>,
    #[serde(default, rename = "type", skip_serializing_if = "Option::is_none")]
    pub pad_type: Option<String>,
    pub number: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub rotation: f64,
    pub shape: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drill: Option<Drill>,
    pub plated: bool,
    pub layers: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub roundrect_ratio: Option<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub primitives: Vec<Graphic>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Footprint {
    pub id: String,
    pub name: String,
    pub source: String,
    pub raw: String,
    pub pads: Vec<Pad>,
    pub graphics: Vec<Graphic>,
    pub diagnostics: Vec<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Pin {
    pub number: String,
    pub name: String,
    pub x: f64,
    pub y: f64,
    pub rotation: f64,
    pub length: f64,
    pub electrical_type: String,
    pub hidden: bool,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SymbolUnit {
    pub unit: u32,
    pub body_style: u32,
    pub pins: Vec<Pin>,
    pub graphics: Vec<Graphic>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(from = "SymbolData")]
pub struct Symbol {
    pub id: String,
    pub name: String,
    pub source: String,
    pub raw: String,
    pub reference: String,
    pub units: Vec<SymbolUnit>,
    pub diagnostics: Vec<String>,
}

#[derive(Deserialize)]
struct SymbolData {
    id: String,
    name: String,
    source: String,
    raw: String,
    reference: String,
    units: Vec<SymbolUnit>,
    diagnostics: Vec<String>,
}

impl From<SymbolData> for Symbol {
    fn from(data: SymbolData) -> Self {
        let mut result = Self {
            id: data.id,
            name: data.name,
            source: data.source,
            raw: data.raw,
            reference: data.reference,
            units: data.units,
            diagnostics: data.diagnostics,
        };
        // Old snapshots only stored a boolean. Recover the lost distinction from
        // their embedded source, never from a possibly changed local library.
        if result
            .units
            .iter()
            .any(|u| u.graphics.iter().any(|g| g.fill && g.fill_mode.is_none()))
        {
            if let Ok(parsed) = super::parser::symbol(&result.raw, &result.name, &result.source) {
                for unit in &mut result.units {
                    if let Some(source) = parsed
                        .units
                        .iter()
                        .find(|u| u.unit == unit.unit && u.body_style == unit.body_style)
                    {
                        // Common/inherited graphics can be gathered in a different
                        // order. Match content, and leave ambiguous styles alone.
                        let mut modes: HashMap<String, Option<FillMode>> = HashMap::new();
                        for original in &source.graphics {
                            let mut candidate = original.clone();
                            candidate.fill_mode = None;
                            if let Ok(key) = serde_json::to_string(&candidate) {
                                modes
                                    .entry(key)
                                    .and_modify(|mode| {
                                        if *mode != original.fill_mode {
                                            *mode = None;
                                        }
                                    })
                                    .or_insert(original.fill_mode);
                            }
                        }
                        for graphic in &mut unit.graphics {
                            if graphic.fill_mode.is_some() {
                                continue;
                            }
                            if let Ok(key) = serde_json::to_string(graphic) {
                                graphic.fill_mode = modes.get(&key).copied().flatten();
                            }
                        }
                    }
                }
            }
        }
        result
    }
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentDefinition {
    pub id: String,
    pub name: String,
    pub part_name: String,
    pub value: String,
    pub reference_prefix: String,
    pub footprint: Footprint,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub symbol: Option<Symbol>,
    pub pin_map: HashMap<String, String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nc_pins: Option<Vec<String>>,
    /// Epoch milliseconds when the definition was added to the local library.
    /// Stamped on first save, preserved on later saves; absent in libraries
    /// saved before the field existed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub created_at: Option<u64>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Terminal {
    pub number: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub net_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub nc: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comment: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ElectricalComponent {
    pub id: String,
    pub definition: ComponentDefinition,
    pub reference: String,
    pub value: String,
    pub part_name: String,
    pub x: f64,
    pub y: f64,
    pub layer_id: String,
    pub rotation: f64,
    pub scale: f64,
    /// Back-side placement: mirrors the footprint's local X before rotation
    /// (must round-trip with the frontend's `ElectricalComponent.flip`,
    /// src/workbench/electrical/model.ts). Absent = not flipped.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flip: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub marking_id: Option<String>,
    pub terminals: Vec<Terminal>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchematicUnit {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body_style: Option<u32>,
    pub id: String,
    pub component_id: String,
    pub unit: u32,
    pub x: f64,
    pub y: f64,
    pub rotation: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flip: Option<bool>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WireAnchor {
    pub component_id: String,
    pub terminal: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<u32>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchematicWire {
    pub id: String,
    pub points: Vec<Point>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<WireAnchor>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<WireAnchor>,
    /// Mid-wire pin anchors (SchematicWire.connections in the frontend);
    /// absent = none. Must round-trip with
    /// src/workbench/electrical/model.ts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub connections: Option<Vec<WireAnchor>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub net_id: Option<String>,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SchematicLabel {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anchor: Option<WireAnchor>,
    pub id: String,
    pub x: f64,
    pub y: f64,
    pub net_id: String,
}
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SchematicDocument {
    pub units: Vec<SchematicUnit>,
    pub wires: Vec<SchematicWire>,
    pub labels: Vec<SchematicLabel>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FontSize {
    pub width: f64,
    pub height: f64,
}

#[cfg(test)]
mod fill_tests {
    use super::*;

    fn symbol() -> Symbol {
        super::super::parser::symbol(
            r#"(kicad_symbol_lib (symbol "Body" (symbol "Body_1_1"
              (rectangle (start -2 1) (end 2 -1) (fill (type background)))
              (circle (center 0 0) (end 1 0) (fill (type outline)))
              (polyline (pts (xy 0 0) (xy 1 1)) (fill (type none))))))"#,
            "Body",
            "fixture",
        )
        .unwrap()
    }

    #[test]
    fn fill_modes_round_trip_and_reject_unknown_modes() {
        let s = symbol();
        let mut json = serde_json::to_value(&s).unwrap();
        assert_eq!(json["units"][0]["graphics"][0]["fillMode"], "background");
        assert_eq!(serde_json::from_value::<Symbol>(json.clone()).unwrap(), s);
        let mut reordered = json.clone();
        for graphic in reordered["units"][0]["graphics"].as_array_mut().unwrap() {
            graphic.as_object_mut().unwrap().remove("fillMode");
        }
        reordered["units"][0]["graphics"]
            .as_array_mut()
            .unwrap()
            .reverse();
        let recovered = serde_json::from_value::<Symbol>(reordered).unwrap();
        assert_eq!(
            recovered.units[0].graphics[0].fill_mode,
            Some(FillMode::None)
        );
        assert_eq!(
            recovered.units[0].graphics[2].fill_mode,
            Some(FillMode::Background)
        );
        json["units"][0]["graphics"][0]["fillMode"] = "invalid".into();
        assert!(serde_json::from_value::<Symbol>(json).is_err());
    }

    #[test]
    fn old_snapshots_recover_fill_modes_from_embedded_source() {
        let s = symbol();
        let mut json = serde_json::to_value(&s).unwrap();
        for graphic in json["units"][0]["graphics"].as_array_mut().unwrap() {
            graphic.as_object_mut().unwrap().remove("fillMode");
        }
        assert_eq!(serde_json::from_value::<Symbol>(json.clone()).unwrap(), s);
        // Never replace edited snapshot geometry with the embedded library.
        json["units"][0]["graphics"][0]["points"][0]["x"] = 20.into();
        let edited = serde_json::from_value::<Symbol>(json.clone()).unwrap();
        assert_eq!(edited.units[0].graphics[0].points[0].x, 20.);
        assert_eq!(edited.units[0].graphics[0].fill_mode, None);
        assert_eq!(
            edited.units[0].graphics[1].fill_mode,
            Some(FillMode::Outline)
        );
        json["raw"] = "unavailable legacy source".into();
        let legacy = serde_json::from_value::<Symbol>(json).unwrap();
        assert!(legacy.units[0].graphics[0].fill);
        assert_eq!(legacy.units[0].graphics[0].fill_mode, None);
    }
}
