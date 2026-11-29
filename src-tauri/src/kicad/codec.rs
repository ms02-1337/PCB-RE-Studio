//! Persisted content-hash interning and bounded IPC snapshot hydration.
use super::parser::hash;
use crate::project::{
    error::{ProjectError, ProjectResult},
    schema::ProjectDoc,
};
use serde_json::{Map, Value};

/// IPC interning uses session-local keys; persisted definitions still use SHA-256.
/// Hydration runs inside the command's blocking job, followed by domain validation.
pub fn decode_snapshot(mut value: Value) -> ProjectResult<ProjectDoc> {
    let definitions = value
        .as_object_mut()
        .and_then(|v| v.remove("definitionSnapshots"));
    if let Some(definitions) = definitions {
        let table = definitions.as_object().ok_or_else(|| {
            ProjectError::invalid_data(&["Invalid definition snapshot table.".into()])
        })?;
        let sizes: std::collections::HashMap<_, _> = table
            .iter()
            .map(|(key, value)| (key.clone(), value.to_string().len()))
            .collect();
        let mut expanded = value.to_string().len();
        if let Some(pcbs) = value
            .pointer_mut("/visualEditor/pcbs")
            .and_then(Value::as_array_mut)
        {
            for pcb in pcbs {
                if let Some(components) = pcb.get_mut("components").and_then(Value::as_array_mut) {
                    for component in components {
                        let object = component.as_object_mut().ok_or_else(|| {
                            ProjectError::corrupt_container("Invalid component snapshot.")
                        })?;
                        if let Some(key) = object.remove("definitionKey") {
                            let key = key.as_str().ok_or_else(|| {
                                ProjectError::corrupt_container("Invalid definition key.")
                            })?;
                            if object.contains_key("definition") {
                                return Err(ProjectError::corrupt_container(
                                    "Ambiguous definition snapshot.",
                                ));
                            }
                            let definition = table.get(key).ok_or_else(|| {
                                ProjectError::corrupt_container("Missing definition snapshot.")
                            })?;
                            expanded += sizes[key];
                            if expanded > 128 * 1024 * 1024 {
                                return Err(ProjectError::corrupt_container(
                                    "Expanded snapshots exceed 128 MiB.",
                                ));
                            }
                            object.insert("definition".into(), definition.clone());
                        }
                    }
                }
            }
        }
    }
    serde_json::from_value(value).map_err(|e| ProjectError::invalid_data(&[e.to_string()]))
}
pub fn encode(doc: &ProjectDoc) -> ProjectResult<String> {
    let mut value =
        serde_json::to_value(doc).map_err(|e| ProjectError::save_failed(e.to_string()))?;
    let mut definitions = Map::new();
    if let Some(pcbs) = value
        .pointer_mut("/visualEditor/pcbs")
        .and_then(Value::as_array_mut)
    {
        for pcb in pcbs {
            if let Some(components) = pcb.get_mut("components").and_then(Value::as_array_mut) {
                for c in components {
                    if let Some(object) = c.as_object_mut() {
                        if let Some(mut definition) = object.remove("definition") {
                            for key in ["footprint", "symbol"] {
                                if let Some(source) =
                                    definition.get_mut(key).and_then(|d| d.get_mut("source"))
                                {
                                    if let Some(path) = source.as_str() {
                                        *source = Value::String(
                                            path.rsplit(['\\', '/']).next().unwrap_or(path).into(),
                                        );
                                    }
                                }
                            }
                            let text = serde_json::to_string(&definition)
                                .map_err(|e| ProjectError::save_failed(e.to_string()))?;
                            let id = hash(&text);
                            definitions.insert(id.clone(), definition);
                            object.insert("definitionRef".into(), Value::String(id));
                        }
                    }
                }
            }
        }
    }
    if definitions.is_empty() {
        return serde_json::to_string(doc).map_err(|e| ProjectError::save_failed(e.to_string()));
    }
    if !definitions.is_empty() {
        value
            .as_object_mut()
            .unwrap()
            .insert("componentDefinitions".into(), Value::Object(definitions));
    }
    serde_json::to_string(&value).map_err(|e| ProjectError::save_failed(e.to_string()))
}
pub fn decode(json: &[u8]) -> ProjectResult<ProjectDoc> {
    let mut value: Value =
        serde_json::from_slice(json).map_err(|e| ProjectError::corrupt_container(e.to_string()))?;
    let definitions = value
        .as_object_mut()
        .and_then(|o| o.remove("componentDefinitions"))
        .unwrap_or(Value::Object(Map::new()));
    let definitions = definitions
        .as_object()
        .ok_or_else(|| ProjectError::corrupt_container("Invalid component definitions table."))?;
    let mut sizes = Map::new();
    for (id, definition) in definitions {
        let text = serde_json::to_string(definition)
            .map_err(|e| ProjectError::corrupt_container(e.to_string()))?;
        if hash(&text) != *id {
            return Err(ProjectError::corrupt_container(
                "Component definition hash mismatch.",
            ));
        }
        sizes.insert(id.clone(), Value::from(text.len()));
    }
    let mut expanded = json.len();
    if let Some(pcbs) = value
        .pointer_mut("/visualEditor/pcbs")
        .and_then(Value::as_array_mut)
    {
        for pcb in pcbs {
            if let Some(components) = pcb.get_mut("components").and_then(Value::as_array_mut) {
                for c in components {
                    if let Some(object) = c.as_object_mut() {
                        if let Some(id) = object.remove("definitionRef") {
                            let id = id.as_str().ok_or_else(|| {
                                ProjectError::corrupt_container("Invalid definition reference.")
                            })?;
                            if object.contains_key("definition") {
                                return Err(ProjectError::corrupt_container(
                                    "Ambiguous component definition.",
                                ));
                            }
                            let definition = definitions.get(id).ok_or_else(|| {
                                ProjectError::corrupt_container("Missing component definition.")
                            })?;
                            expanded += sizes[id].as_u64().unwrap_or(0) as usize;
                            if expanded > 128 * 1024 * 1024 {
                                return Err(ProjectError::corrupt_container(
                                    "Expanded component snapshots exceed 128 MiB.",
                                ));
                            }
                            object.insert("definition".into(), definition.clone());
                        }
                    }
                }
            }
        }
    }
    serde_json::from_value(value).map_err(|e| ProjectError::corrupt_container(e.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    fn document() -> ProjectDoc {
        let mut value = serde_json::to_value(crate::project::schema::new_doc(
            "test",
            "2026-01-01T00:00:00Z",
        ))
        .unwrap();
        let definition = json!({"id":"d","name":"Resistor","partName":"R","value":"10k","referencePrefix":"R","footprint":{"id":"f","name":"R","source":"R","raw":"(footprint R)","pads":[{"number":"1","x":0,"y":0,"width":1,"height":1,"rotation":0,"shape":"rect","plated":false,"layers":["F.Cu"]}],"graphics":[],"diagnostics":[]},"pinMap":{}});
        let component = |id: &str, reference: &str| json!({"id":id,"reference":reference,"definition":definition,"value":"10k","partName":"R","x":0,"y":0,"layerId":"front","rotation":0,"scale":1,"terminals":[{"number":"1"}]});
        value["visualEditor"] = json!({"activePcbId":"p","pcbs":[{"id":"p","name":"PCB","layers":["front"],"images":[],"components":[component("c1","R1"),component("c2","R2")]}]});
        serde_json::from_value(value).unwrap()
    }
    #[test]
    fn definitions_intern_and_hydrate_without_runtime_changes() {
        let doc = document();
        crate::project::schema::validate(&doc).unwrap();
        let encoded = encode(&doc).unwrap();
        let value: Value = serde_json::from_str(&encoded).unwrap();
        assert_eq!(value["componentDefinitions"].as_object().unwrap().len(), 1);
        assert!(value["visualEditor"]["pcbs"][0]["components"][0]
            .get("definition")
            .is_none());
        assert_eq!(decode(encoded.as_bytes()).unwrap(), doc);
    }
    #[test]
    fn missing_and_tampered_snapshots_reject() {
        let mut value: Value = serde_json::from_str(&encode(&document()).unwrap()).unwrap();
        let key = value["componentDefinitions"]
            .as_object()
            .unwrap()
            .keys()
            .next()
            .unwrap()
            .clone();
        value["componentDefinitions"][&key]["name"] = json!("tampered");
        assert!(decode(serde_json::to_string(&value).unwrap().as_bytes()).is_err());
        value["componentDefinitions"] = json!({});
        assert!(decode(serde_json::to_string(&value).unwrap().as_bytes()).is_err());
    }
    #[test]
    fn invalid_nc_and_dangling_anchor_reject() {
        let mut doc = document();
        let c = &mut doc.visual_editor.as_mut().unwrap().pcbs[0].components[0];
        c.terminals[0].net_id = Some("missing".into());
        c.terminals[0].nc = Some(true);
        assert!(crate::project::schema::validate(&doc).is_err());
    }
    #[test]
    fn legacy_encode_unchanged() {
        let doc = crate::project::schema::new_doc("old", "2026-01-01T00:00:00Z");
        assert_eq!(encode(&doc).unwrap(), serde_json::to_string(&doc).unwrap());
    }
    #[test]
    fn component_flip_round_trips_and_stays_absent_for_legacy_files() {
        // Back-side mirror flag survives encode/decode...
        let mut doc = document();
        doc.visual_editor.as_mut().unwrap().pcbs[0].components[0].flip = Some(true);
        let encoded = encode(&doc).unwrap();
        let value: Value = serde_json::from_str(&encoded).unwrap();
        assert_eq!(
            value["visualEditor"]["pcbs"][0]["components"][0]["flip"],
            json!(true)
        );
        assert_eq!(decode(encoded.as_bytes()).unwrap(), doc);
        // ...and a component without it serializes without the key at all,
        // keeping legacy files byte-identical (ADR 0003 additive pattern).
        let plain = document();
        let encoded = encode(&plain).unwrap();
        let value: Value = serde_json::from_str(&encoded).unwrap();
        assert!(value["visualEditor"]["pcbs"][0]["components"][0]
            .get("flip")
            .is_none());
        assert_eq!(decode(encoded.as_bytes()).unwrap(), plain);
    }
    #[test]
    fn unplated_drilled_pads_are_non_electrical_terminals() {
        // A drilled pad without plating is a mounting hole, not a terminal:
        // the frontend's terminalNumbers excludes it, so validation must too
        // — otherwise a clean save is rejected demanding a terminal record.
        let mut doc = document();
        {
            let pcb = doc.visual_editor.as_mut().unwrap().pcbs[0]
                .components
                .first_mut()
                .unwrap();
            pcb.definition
                .footprint
                .pads
                .push(crate::kicad::types::Pad {
                    number: "3".into(),
                    x: 0.,
                    y: 0.,
                    width: 2.,
                    height: 2.,
                    rotation: 0.,
                    shape: "circle".into(),
                    drill: Some(crate::kicad::types::Drill {
                        width: 1.,
                        height: 1.,
                        x: 0.,
                        y: 0.,
                    }),
                    plated: false,
                    layers: vec!["F.Cu".into()],
                    anchor: None,
                    pad_type: None,
                    roundrect_ratio: None,
                    primitives: vec![],
                });
        }
        // c1 keeps only its terminal record for pad "1" and validates clean.
        assert!(crate::project::schema::validate(&doc).is_ok());
        // Conversely a terminal record for the mounting hole is now invalid:
        // the pad set no longer contains "3".
        doc.visual_editor.as_mut().unwrap().pcbs[0].components[0]
            .terminals
            .push(crate::kicad::types::Terminal {
                number: "3".into(),
                net_id: None,
                nc: None,
                comment: None,
            });
        assert!(crate::project::schema::validate(&doc).is_err());
    }
    #[test]
    fn ipc_snapshots_round_trip_and_reject_missing_or_ambiguous_keys() {
        let doc = document();
        let mut value = serde_json::to_value(&doc).unwrap();
        let components = value["visualEditor"]["pcbs"][0]["components"]
            .as_array_mut()
            .unwrap();
        let definition = components[0]["definition"].clone();
        for c in components {
            c.as_object_mut().unwrap().remove("definition");
            c["definitionKey"] = json!("d0");
        }
        value["definitionSnapshots"] = json!({"d0": definition});
        assert_eq!(decode_snapshot(value.clone()).unwrap(), doc);
        let mut ambiguous = value.clone();
        ambiguous["visualEditor"]["pcbs"][0]["components"][0]["definition"] = json!({});
        assert!(decode_snapshot(ambiguous).is_err());
        value["definitionSnapshots"] = json!({});
        assert!(decode_snapshot(value).is_err());
    }
}
