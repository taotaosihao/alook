use crate::model::{Element, Page, Screen, StableIds, Window};
use crate::policy;
use base64::Engine as _;
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, TryLockError};

const SPARSE_LABELS: usize = 4;
const REMEMBERED_CALLS: usize = 256;
const MAX_TEXT: usize = 4_000;
/// Password prompts and the login window belong to the owner alone.
const OWNER_ONLY: &[&str] = &[
    "com.apple.SecurityAgent",
    "com.apple.loginwindow",
    "com.apple.UserNotificationCenter",
    "com.apple.keychainaccess",
    "com.apple.Passwords",
    "com.1password.1password",
];
/// Every press in these apps needs the owner, whatever the button says.
const ALWAYS_ASK: &[&str] = &["com.apple.systempreferences", "com.apple.SystemPreferences"];

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Answer {
    Yes,
    No,
    TimedOut,
}

pub trait Owner: Send + Sync {
    fn confirm(&self, app: &str, step: &str, content: &str) -> Answer;
}

#[derive(Clone, Debug, PartialEq)]
struct Consent {
    app: String,
    step: String,
    content: String,
}

struct State<S: Screen> {
    screen: S,
    ids: StableIds,
    calls: VecDeque<String>,
}

pub struct Engine<S: Screen> {
    state: Mutex<State<S>>,
    owner: Arc<dyn Owner>,
    enabled: Arc<AtomicBool>,
}

enum Failure {
    Before(String),
    After(String),
}

impl From<String> for Failure {
    fn from(reason: String) -> Self {
        Self::Before(reason)
    }
}

impl From<&str> for Failure {
    fn from(reason: &str) -> Self {
        Self::Before(reason.to_string())
    }
}

fn error(reason: &str) -> Value {
    json!({ "error": reason })
}

fn text<'a>(args: &'a Value, key: &str) -> Result<&'a str, Failure> {
    args.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| "invalid_arguments".into())
}

fn flag(args: &Value, key: &str) -> Result<bool, Failure> {
    match args.get(key) {
        None => Ok(false),
        Some(Value::Bool(value)) => Ok(*value),
        Some(_) => Err("invalid_arguments".into()),
    }
}

fn number(args: &Value, key: &str) -> Result<f64, Failure> {
    args.get(key)
        .and_then(Value::as_f64)
        .filter(|value| value.is_finite() && *value >= 0.0)
        .ok_or_else(|| "invalid_arguments".into())
}

impl<S: Screen> Engine<S> {
    pub fn new(screen: S, owner: Arc<dyn Owner>, enabled: Arc<AtomicBool>) -> Self {
        Self {
            state: Mutex::new(State {
                screen,
                ids: StableIds::default(),
                calls: VecDeque::new(),
            }),
            owner,
            enabled,
        }
    }

    /// One call at a time. While the owner is being asked, every other call is refused, so nothing can answer for them.
    pub fn call(&self, request: &Value) -> Value {
        if !self.enabled.load(Ordering::SeqCst) {
            return error("control_disabled");
        }
        let mut state = match self.state.try_lock() {
            Ok(state) => state,
            Err(TryLockError::WouldBlock) => return error("busy"),
            Err(TryLockError::Poisoned(poisoned)) => poisoned.into_inner(),
        };
        if let Some(call) = request.get("callId").and_then(Value::as_str) {
            if state.calls.iter().any(|known| known == call) {
                return error("duplicate_call");
            }
            if state.calls.len() >= REMEMBERED_CALLS {
                state.calls.pop_front();
            }
            state.calls.push_back(call.to_string());
        }
        let tool = request.get("tool").and_then(Value::as_str).unwrap_or("");
        let empty = json!({});
        let args = request.get("arguments").unwrap_or(&empty);
        let mut confirmed = false;
        let mut result = match self.run(&mut state, tool, args, &mut confirmed) {
            Ok(result) => result,
            Err(Failure::Before(reason)) => error(&reason),
            Err(Failure::After(reason)) => json!({ "error": "result_unknown", "reason": reason }),
        };
        if confirmed {
            result["confirmed"] = true.into();
        }
        result
    }

    fn require_on(&self) -> Result<(), Failure> {
        if self.enabled.load(Ordering::SeqCst) {
            Ok(())
        } else {
            Err("control_stopped".into())
        }
    }

    fn read(state: &mut State<S>) -> Result<Page<S::Handle>, String> {
        let mut window = state.screen.read()?;
        if OWNER_ONLY.contains(&window.app.as_str()) {
            return Err("manual_control".into());
        }
        let labelled = window
            .elements
            .iter()
            .filter(|(element, _)| !element.labels().is_empty())
            .count();
        let mut ocr = None;
        if labelled < SPARSE_LABELS {
            ocr = Some(if window.has_password {
                "password_field"
            } else {
                match state.screen.recognize(&window) {
                    Ok(lines) => {
                        window
                            .elements
                            .extend(lines.into_iter().map(|line| (line, None)));
                        "ok"
                    }
                    Err(_) => "unavailable",
                }
            });
        }
        let elements: Vec<Element> = window
            .elements
            .iter()
            .map(|(element, _)| element.clone())
            .collect();
        let ids = state
            .ids
            .assign(&format!("{}/{}", window.app, window.id), &elements);
        Ok(Page { window, ids, ocr })
    }

    fn names(window: &Window<S::Handle>, target: &Element) -> Vec<String> {
        let own = target.labels();
        if !own.is_empty() {
            return own;
        }
        window
            .elements
            .iter()
            .filter(|(element, _)| {
                let (x, y) = element.frame.center();
                target.frame.contains(x, y)
            })
            .flat_map(|(element, _)| element.labels())
            .take(6)
            .collect()
    }

    fn press_consent(
        page: &Page<S::Handle>,
        target: Option<&Element>,
        described: &str,
    ) -> Option<Consent> {
        if target.is_some_and(|element| element.editable) {
            return None;
        }
        let names = target
            .map(|element| Self::names(&page.window, element))
            .unwrap_or_default();
        let resource = target
            .map(|element| element.resource.as_str())
            .unwrap_or("");
        let screen: Vec<String> = page
            .window
            .elements
            .iter()
            .flat_map(|(element, _)| element.labels())
            .collect();
        let draft = page.draft();
        let needed = ALWAYS_ASK.contains(&page.window.app.as_str())
            || policy::press_needs_owner(&names, resource, &screen, !draft.is_empty())
            || policy::sensitive(described, true);
        let step = [names.join(" "), described.to_string(), resource.to_string()]
            .into_iter()
            .find(|name| !name.trim().is_empty())
            .unwrap_or_default();
        needed.then(|| Consent {
            app: page.window.app.clone(),
            step: step.chars().take(200).collect(),
            content: draft,
        })
    }

    fn submit_consent(
        page: &Page<S::Handle>,
        field: Option<&Element>,
        content: &str,
    ) -> Option<Consent> {
        let names = field
            .map(|field| {
                vec![
                    field.hint.clone(),
                    field.description.clone(),
                    field.resource.clone(),
                ]
            })
            .unwrap_or_default();
        policy::submit_needs_owner(field.is_some_and(|field| field.search), &names).then(|| {
            Consent {
                app: page.window.app.clone(),
                step: "Enter".into(),
                content: content.to_string(),
            }
        })
    }

    fn run(
        &self,
        state: &mut State<S>,
        tool: &str,
        args: &Value,
        confirmed: &mut bool,
    ) -> Result<Value, Failure> {
        if tool == "status" {
            return Ok(json!({
                "accessibility": state.screen.accessibility(), "screenCapture": state.screen.capture_allowed(), "screen": "main",
            }));
        }
        if !state.screen.accessibility() {
            return Err("permission_missing".into());
        }
        if state.screen.locked() {
            return Err("locked".into());
        }
        match tool {
            "screen_read" => return Ok(Self::read(state)?.json()),
            "app_list" => {
                let query = args
                    .get("query")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .trim()
                    .to_lowercase();
                let entries: Vec<Value> = state
                    .screen
                    .apps(&query)
                    .into_iter()
                    .take(100)
                    .map(|app| json!({ "label": app.label, "package": app.package }))
                    .collect();
                return Ok(json!({ "entries": entries }));
            }
            "app_start" => return self.start(state, text(args, "package")?),
            "screenshot" => {
                let page = Self::read(state)?;
                if page.window.app != text(args, "package")? {
                    return Err("wrong_window".into());
                }
                if page.window.has_password {
                    return Err("password_field".into());
                }
                let picture = state.screen.capture(&page.window)?;
                return Ok(json!({
                    "width": picture.width, "height": picture.height, "mimeType": "image/jpeg",
                    "imageBase64": base64::engine::general_purpose::STANDARD.encode(picture.jpeg),
                }));
            }
            _ => {}
        }

        let mut approved: Option<Consent> = None;
        loop {
            let before = Self::read(state)?;
            let id = args
                .get("id")
                .map(|id| id.as_str().ok_or(Failure::from("invalid_arguments")))
                .transpose()?;
            let target = id.and_then(|id| before.find(id));
            if id.is_some() && target.is_none() {
                let mut page = before.json();
                page["error"] = "stale_target".into();
                return Ok(page);
            }
            let step = self.plan(&before, target, tool, args)?;
            if step.consent != approved {
                let Some(consent) = step.consent.filter(|_| approved.is_none()) else {
                    return Err("stale_target".into());
                };
                match self
                    .owner
                    .confirm(&before.window.name, &consent.step, &consent.content)
                {
                    Answer::Yes => {}
                    Answer::No => return Err("user_declined".into()),
                    Answer::TimedOut => return Err("confirmation_timed_out".into()),
                }
                self.require_on()?;
                if state.screen.locked() {
                    return Err("confirmation_phone_locked".into());
                }
                *confirmed = true;
                state.screen.activate(before.window.pid)?;
                approved = Some(consent);
                continue;
            }
            self.require_on()?;
            Self::act(state, &before, target, &step.action)?;
            state.screen.pause(300);
            let after = Self::read(state).map_err(Failure::After)?;
            let mut result = after.json();
            result["changed"] = after.differs(&before).into();
            return Ok(result);
        }
    }

    fn start(&self, state: &mut State<S>, package: &str) -> Result<Value, Failure> {
        let valid = |c: char| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_');
        if package.is_empty()
            || package.len() > 200
            || package.starts_with('-')
            || !package.chars().all(valid)
        {
            return Err("invalid_arguments".into());
        }
        if OWNER_ONLY.contains(&package) {
            return Err("manual_control".into());
        }
        state.screen.launch(package)?;
        for _ in 0..25 {
            state.screen.pause(200);
            self.require_on()?;
            if let Ok(page) = Self::read(state) {
                if page.window.app.eq_ignore_ascii_case(package) {
                    let mut result = page.json();
                    result["changed"] = true.into();
                    return Ok(result);
                }
            }
        }
        Err("app_not_foreground".into())
    }

    fn plan(
        &self,
        page: &Page<S::Handle>,
        target: Option<&(Element, Option<S::Handle>)>,
        tool: &str,
        args: &Value,
    ) -> Result<Step, Failure> {
        let element = target.map(|(element, _)| element);
        match tool {
            "click" => {
                let element = element.ok_or("invalid_arguments")?;
                if !element.enabled {
                    return Err("element_disabled".into());
                }
                Ok(Step {
                    consent: Self::press_consent(page, Some(element), ""),
                    action: Action::Press,
                })
            }
            "tap_point" => {
                let description = text(args, "description")?.trim();
                if description.is_empty() {
                    return Err("invalid_arguments".into());
                }
                if text(args, "package")? != page.window.app {
                    return Err("stale_target".into());
                }
                let (x, y) = (number(args, "x")?, number(args, "y")?);
                let (width, height) = (number(args, "width")?, number(args, "height")?);
                let frame = page.window.frame;
                let shape = |width: f64, height: f64| width / height.max(1.0);
                if x >= width
                    || y >= height
                    || (shape(width, height) / shape(frame.width, frame.height) - 1.0).abs() > 0.02
                {
                    return Err("stale_target".into());
                }
                let (x, y) = (
                    frame.x + x * frame.width / width,
                    frame.y + y * frame.height / height,
                );
                let hit = page
                    .window
                    .elements
                    .iter()
                    .map(|(element, _)| element)
                    .filter(|element| !element.scrollable && element.frame.contains(x, y))
                    .min_by(|a, b| {
                        (a.frame.width * a.frame.height)
                            .total_cmp(&(b.frame.width * b.frame.height))
                    });
                Ok(Step {
                    consent: Self::press_consent(page, hit, description),
                    action: Action::Tap(x, y),
                })
            }
            "input" => {
                let value = text(args, "text")?;
                if value.chars().count() > MAX_TEXT {
                    return Err("invalid_arguments".into());
                }
                let field = element
                    .or_else(|| page.focused().map(|(element, _)| element))
                    .ok_or("no_focused_input")?;
                if !field.editable || !field.enabled {
                    return Err("no_focused_input".into());
                }
                let submit = flag(args, "submit")?;
                let sent = submit || value.contains('\n') && !field.search;
                Ok(Step {
                    consent: if sent {
                        Self::submit_consent(page, Some(field), value)
                    } else {
                        None
                    },
                    action: Action::Type {
                        text: value.to_string(),
                        append: flag(args, "append")?,
                        submit,
                    },
                })
            }
            "scroll" => {
                let element = element
                    .filter(|element| element.scrollable)
                    .ok_or("invalid_arguments")?;
                let (x, y) = element.frame.center();
                let forward = match text(args, "direction")? {
                    "forward" => true,
                    "backward" => false,
                    _ => return Err("invalid_arguments".into()),
                };
                Ok(Step {
                    consent: None,
                    action: Action::Scroll(x, y, forward),
                })
            }
            "screen_key" => {
                let key = text(args, "key")?;
                let consent = if key == "enter" {
                    let focused = page.focused().map(|(element, _)| element);
                    Self::submit_consent(page, focused, &page.draft())
                } else if key == "space" && page.focused().is_none() {
                    Some(Consent {
                        app: page.window.app.clone(),
                        step: "Space".into(),
                        content: String::new(),
                    })
                } else if policy::safe_key(key) {
                    None
                } else {
                    return Err("invalid_arguments".into());
                };
                Ok(Step {
                    consent,
                    action: Action::Key(key.to_string()),
                })
            }
            _ => Err("unsupported_tool".into()),
        }
    }

    fn act(
        state: &mut State<S>,
        page: &Page<S::Handle>,
        target: Option<&(Element, Option<S::Handle>)>,
        action: &Action,
    ) -> Result<(), Failure> {
        let pid = page.window.pid;
        let screen = &mut state.screen;
        match action {
            Action::Press => {
                let (element, handle) = target.ok_or("stale_target")?;
                if let Some(handle) = handle {
                    if screen.press(handle).map_err(Failure::After)? {
                        return Ok(());
                    }
                }
                let (x, y) = element.frame.center();
                screen.tap(pid, x, y)?;
            }
            Action::Tap(x, y) => screen.tap(pid, *x, *y)?,
            Action::Type {
                text,
                append,
                submit,
            } => {
                let (_, handle) = target
                    .or_else(|| page.focused())
                    .ok_or("no_focused_input")?;
                screen
                    .type_text(
                        pid,
                        handle.as_ref().ok_or("no_focused_input")?,
                        text,
                        *append,
                    )
                    .map_err(Failure::After)?;
                if *submit {
                    screen.key(pid, "enter").map_err(Failure::After)?;
                }
            }
            Action::Scroll(x, y, forward) => screen.scroll(pid, *x, *y, *forward)?,
            Action::Key(key) => screen.key(pid, key)?,
        }
        Ok(())
    }
}

struct Step {
    consent: Option<Consent>,
    action: Action,
}

enum Action {
    Press,
    Tap(f64, f64),
    Type {
        text: String,
        append: bool,
        submit: bool,
    },
    Scroll(f64, f64, bool),
    Key(String),
}
