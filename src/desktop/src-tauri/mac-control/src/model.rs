use serde_json::{json, Value};
use std::collections::BTreeMap;

const SAME_ELEMENT_DISTANCE: f64 = 48.0;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Frame {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

impl Frame {
    pub fn center(&self) -> (f64, f64) {
        (self.x + self.width / 2.0, self.y + self.height / 2.0)
    }

    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && y >= self.y && x < self.x + self.width && y < self.y + self.height
    }
}

#[derive(Clone, Debug, Default, PartialEq)]
pub struct Element {
    pub kind: String,
    pub resource: String,
    pub text: String,
    pub description: String,
    pub hint: String,
    pub frame: Frame,
    pub editable: bool,
    pub search: bool,
    pub clickable: bool,
    pub scrollable: bool,
    pub enabled: bool,
    pub checked: Option<bool>,
    pub selected: bool,
    pub focused: bool,
    pub ocr: bool,
}

impl Element {
    pub fn labels(&self) -> Vec<String> {
        [&self.text, &self.description]
            .into_iter()
            .filter(|label| !label.trim().is_empty())
            .cloned()
            .collect()
    }

    fn same_target(&self, other: &Element) -> bool {
        self.kind == other.kind
            && self.resource == other.resource
            && self.description == other.description
            && self.editable == other.editable
            && (self.editable || self.text == other.text)
    }

    fn json(&self, id: &str) -> Value {
        let (x, y) = self.frame.center();
        let mut value =
            json!({ "id": id, "type": self.kind, "x": x.round() as i64, "y": y.round() as i64 });
        let entry = value.as_object_mut().expect("object");
        for (key, text, limit) in [
            ("resource", &self.resource, 256),
            ("text", &self.text, 1024),
            ("description", &self.description, 512),
        ] {
            if !text.is_empty() {
                entry.insert(
                    key.into(),
                    text.chars().take(limit).collect::<String>().into(),
                );
            }
        }
        if !self.hint.is_empty() && self.description.is_empty() {
            entry.insert(
                "description".into(),
                self.hint.chars().take(512).collect::<String>().into(),
            );
        }
        for (key, set) in [
            ("editable", self.editable),
            ("clickable", self.clickable),
            ("scrollable", self.scrollable),
            ("selected", self.selected),
        ] {
            if set {
                entry.insert(key.into(), true.into());
            }
        }
        if !self.enabled {
            entry.insert("enabled".into(), false.into());
        }
        if let Some(checked) = self.checked {
            entry.insert("checked".into(), checked.into());
        }
        if self.ocr {
            entry.insert("source".into(), "ocr".into());
        }
        value
    }
}

pub struct Window<H> {
    pub app: String,
    pub name: String,
    pub pid: i32,
    pub id: String,
    pub frame: Frame,
    pub has_password: bool,
    pub elements: Vec<(Element, Option<H>)>,
}

pub struct App {
    pub label: String,
    pub package: String,
}

pub struct Picture {
    pub jpeg: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

/// What the engine needs from the system. Coordinates are screen points from the top left.
pub trait Screen {
    type Handle: Clone;
    fn accessibility(&self) -> bool;
    fn capture_allowed(&self) -> bool;
    fn locked(&self) -> bool;
    fn read(&mut self) -> Result<Window<Self::Handle>, String>;
    fn recognize(&mut self, window: &Window<Self::Handle>) -> Result<Vec<Element>, String>;
    fn capture(&mut self, window: &Window<Self::Handle>) -> Result<Picture, String>;
    fn activate(&mut self, pid: i32) -> Result<(), String>;
    fn press(&mut self, handle: &Self::Handle) -> Result<bool, String>;
    fn tap(&mut self, pid: i32, x: f64, y: f64) -> Result<(), String>;
    fn type_text(
        &mut self,
        pid: i32,
        handle: &Self::Handle,
        text: &str,
        append: bool,
    ) -> Result<(), String>;
    fn key(&mut self, pid: i32, key: &str) -> Result<(), String>;
    fn scroll(&mut self, pid: i32, x: f64, y: f64, forward: bool) -> Result<(), String>;
    fn apps(&mut self, query: &str) -> Vec<App>;
    fn launch(&mut self, package: &str) -> Result<(), String>;
    fn pause(&mut self, milliseconds: u64);
}

#[derive(Default)]
pub struct StableIds {
    next: u64,
    window: String,
    previous: BTreeMap<String, Element>,
}

impl StableIds {
    pub fn assign(&mut self, window: &str, elements: &[Element]) -> Vec<String> {
        let mut free = if window == self.window {
            std::mem::take(&mut self.previous)
        } else {
            BTreeMap::new()
        };
        let mut result = BTreeMap::new();
        let mut ids = Vec::with_capacity(elements.len());
        for element in elements {
            let (x, y) = element.frame.center();
            let distance = |other: &Element| {
                let (ox, oy) = other.frame.center();
                (x - ox).hypot(y - oy)
            };
            let id = free
                .iter()
                .filter(|(_, other)| {
                    element.same_target(other) && distance(other) <= SAME_ELEMENT_DISTANCE
                })
                .min_by(|a, b| distance(a.1).total_cmp(&distance(b.1)))
                .map(|(id, _)| id.clone())
                .unwrap_or_else(|| {
                    self.next += 1;
                    format!("m{}", self.next)
                });
            free.remove(&id);
            result.insert(id.clone(), element.clone());
            ids.push(id);
        }
        self.window = window.to_string();
        self.previous = result;
        ids
    }
}

pub struct Page<H> {
    pub window: Window<H>,
    pub ids: Vec<String>,
    pub ocr: Option<&'static str>,
}

impl<H> Page<H> {
    pub fn find(&self, id: &str) -> Option<&(Element, Option<H>)> {
        let at = self.ids.iter().position(|known| known == id)?;
        self.window.elements.get(at)
    }

    pub fn focused(&self) -> Option<&(Element, Option<H>)> {
        self.window
            .elements
            .iter()
            .find(|(element, _)| element.focused && element.editable)
    }

    pub fn draft(&self) -> String {
        self.focused()
            .map(|(element, _)| element.text.trim().to_string())
            .unwrap_or_default()
    }

    pub fn differs(&self, before: &Page<H>) -> bool {
        self.window.app != before.window.app
            || self.window.id != before.window.id
            || self.ids != before.ids
            || !self
                .window
                .elements
                .iter()
                .map(|(element, _)| element)
                .eq(before.window.elements.iter().map(|(element, _)| element))
    }

    pub fn json(&self) -> Value {
        let nodes: Vec<Value> = self
            .window
            .elements
            .iter()
            .zip(&self.ids)
            .map(|((element, _), id)| element.json(id))
            .collect();
        let mut page = json!({
            "package": self.window.app, "appName": self.window.name, "window": self.window.id, "nodes": nodes, "full": true,
        });
        if let Some(status) = self.ocr {
            page["ocrStatus"] = status.into();
        }
        page
    }
}
