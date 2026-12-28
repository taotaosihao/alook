use crate::engine::{Answer, Owner};
use crate::image::jpeg_size;
use crate::model::{App, Element, Frame, Picture, Screen, Window};
use objc2::rc::autoreleasepool;
use objc2::runtime::AnyObject;
use objc2::AnyThread;
use objc2_app_kit::{NSApplicationActivationOptions, NSRunningApplication, NSWorkspace};
use objc2_application_services::{
    kAXTrustedCheckOptionPrompt, AXCopyMultipleAttributeOptions, AXError, AXIsProcessTrusted,
    AXIsProcessTrustedWithOptions, AXUIElement, AXValue, AXValueType,
};
use objc2_core_foundation::{
    CFArray, CFBoolean, CFDictionary, CFNumber, CFRetained, CFString, CFType, CFUserNotification,
    CGPoint, CGSize, ConcreteType,
};
use objc2_core_graphics::{
    CGEvent, CGEventFlags, CGEventTapLocation, CGEventType, CGMouseButton,
    CGPreflightScreenCaptureAccess, CGRequestScreenCaptureAccess, CGScrollEventUnit,
    CGSessionCopyCurrentDictionary, CGWindowListCopyWindowInfo, CGWindowListOption,
};
use objc2_foundation::{NSArray, NSBundle, NSDictionary, NSFileManager, NSLocale, NSString, NSURL};
use objc2_vision::{
    VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel,
};
use std::collections::VecDeque;
use std::ffi::c_void;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::ptr::NonNull;
use std::time::{Duration, Instant};

const MAX_VISITED: usize = 1_500;
const MAX_ELEMENTS: usize = 300;
const READ_LIMIT: Duration = Duration::from_millis(2_500);
const PICTURE_SIZE: &str = "1440";
const CONFIRM_SECONDS: f64 = 90.0;
const CAUTION_ALERT: usize = 2;
const ALTERNATE_BUTTON: usize = 1;
const NO_BUTTON: usize = 3;
const ATTRIBUTES: [&str; 14] = [
    "AXRole",
    "AXSubrole",
    "AXTitle",
    "AXDescription",
    "AXValue",
    "AXPlaceholderValue",
    "AXIdentifier",
    "AXEnabled",
    "AXFocused",
    "AXSelected",
    "AXPosition",
    "AXSize",
    "AXChildren",
    "AXHelp",
];
const PRESSABLE: &[&str] = &[
    "AXButton",
    "AXCheckBox",
    "AXRadioButton",
    "AXPopUpButton",
    "AXMenuButton",
    "AXMenuItem",
    "AXMenuBarItem",
    "AXLink",
    "AXDisclosureTriangle",
    "AXRow",
    "AXCell",
];

#[derive(Clone)]
pub struct Handle(CFRetained<AXUIElement>);

pub struct MacScreen {
    folder: PathBuf,
    names: CFRetained<CFArray<CFString>>,
    pictures: u64,
}

// Accessibility elements and arrays are immutable CoreFoundation references; the engine uses them from one call at a time.
unsafe impl Send for MacScreen {}

fn attribute(element: &AXUIElement, name: &str) -> Option<CFRetained<CFType>> {
    let mut value: *const CFType = std::ptr::null();
    let error = unsafe {
        element.copy_attribute_value(&CFString::from_str(name), NonNull::from(&mut value))
    };
    if error != AXError::Success {
        return None;
    }
    NonNull::new(value.cast_mut()).map(|value| unsafe { CFRetained::from_raw(value) })
}

fn cast<T: ConcreteType>(value: &CFType) -> Option<CFRetained<T>> {
    value
        .downcast_ref::<T>()
        .map(|value| unsafe { CFRetained::retain(NonNull::from(value)) })
}

fn child(element: &AXUIElement, name: &str) -> Option<CFRetained<AXUIElement>> {
    attribute(element, name).and_then(|value| cast(&value))
}

fn text(value: &CFType) -> String {
    value
        .downcast_ref::<CFString>()
        .map(|text| text.to_string())
        .unwrap_or_default()
}

fn truth(value: &CFType) -> Option<bool> {
    if let Some(value) = value.downcast_ref::<CFBoolean>() {
        return Some(value.as_bool());
    }
    value
        .downcast_ref::<CFNumber>()
        .and_then(|value| value.as_i64())
        .map(|value| value != 0)
}

fn frame(position: &CFType, size: &CFType) -> Option<Frame> {
    let (mut point, mut area) = (
        CGPoint { x: 0.0, y: 0.0 },
        CGSize {
            width: 0.0,
            height: 0.0,
        },
    );
    let position = position.downcast_ref::<AXValue>()?;
    let size = size.downcast_ref::<AXValue>()?;
    let read = unsafe {
        position.value(
            AXValueType::CGPoint,
            NonNull::from(&mut point).cast::<c_void>(),
        ) && size.value(
            AXValueType::CGSize,
            NonNull::from(&mut area).cast::<c_void>(),
        )
    };
    read.then_some(Frame {
        x: point.x,
        y: point.y,
        width: area.width,
        height: area.height,
    })
}

fn element_frame(element: &AXUIElement) -> Option<Frame> {
    frame(
        &*attribute(element, "AXPosition")?,
        &*attribute(element, "AXSize")?,
    )
}

fn pid_of(element: &AXUIElement) -> Option<i32> {
    let mut pid = 0;
    (unsafe { element.pid(NonNull::from(&mut pid)) } == AXError::Success).then_some(pid)
}

fn entry(dictionary: &CFDictionary, key: &str) -> Option<CFRetained<CFType>> {
    let key = CFString::from_str(key);
    let value = unsafe { dictionary.value((&*key as *const CFString).cast()) };
    NonNull::new(value.cast_mut().cast::<CFType>())
        .map(|value| unsafe { CFRetained::retain(value) })
}

#[allow(clippy::disallowed_methods)]
fn run(program: &str, arguments: &[&str]) -> bool {
    let Ok(mut process) = Command::new(program)
        .args(arguments)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
    else {
        return false;
    };
    let deadline = Instant::now() + Duration::from_secs(8);
    loop {
        match process.try_wait() {
            Ok(Some(status)) => return status.success(),
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(20)),
            _ => {
                let _ = process.kill();
                let _ = process.wait();
                return false;
            }
        }
    }
}

fn key_code(key: &str) -> Option<(u16, bool)> {
    let (name, command) = match key.strip_prefix("cmd+") {
        Some(name) => (name, true),
        None => (key, false),
    };
    let code = match name {
        "enter" => 36,
        "tab" => 48,
        "space" => 49,
        "delete" => 51,
        "escape" => 53,
        "left" => 123,
        "right" => 124,
        "down" => 125,
        "up" => 126,
        "page_up" => 116,
        "page_down" => 121,
        "a" => 0,
        "s" => 1,
        "f" => 3,
        "z" => 6,
        "x" => 7,
        "c" => 8,
        "v" => 9,
        "t" => 17,
        "l" => 37,
        "n" => 45,
        _ => return None,
    };
    Some((code, command))
}

/// Opens the system prompts for the two permissions. True when both are already granted.
pub fn request_permissions() -> bool {
    let options = CFDictionary::from_slices(
        &[unsafe { kAXTrustedCheckOptionPrompt }],
        &[CFBoolean::new(true)],
    );
    let trusted = unsafe { AXIsProcessTrustedWithOptions(Some((*options).as_ref())) };
    let capture = CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess();
    trusted && capture
}

fn prefers_chinese() -> bool {
    NSLocale::preferredLanguages()
        .firstObject()
        .is_some_and(|language| language.to_string().starts_with("zh"))
}

/// Asks with a system alert that closes itself. "Don't allow" is the default button, so a stray Enter approves nothing.
pub struct MacOwner;

impl Owner for MacOwner {
    fn confirm(&self, app: &str, step: &str, content: &str) -> Answer {
        let chinese = prefers_chinese();
        let step: String = step.split_whitespace().collect::<Vec<_>>().join(" ");
        let shown: String = content.chars().take(600).collect();
        let more = if shown.len() < content.len() {
            "…"
        } else {
            ""
        };
        let (title, action, detail, refuse, allow) = if chinese {
            (
                format!("允许机器人操作“{app}”吗？"),
                "操作",
                "内容",
                "不允许",
                "允许这一次",
            )
        } else {
            (
                format!("Let the bot do this in {app}?"),
                "Action",
                "Content",
                "Don't Allow",
                "Allow Once",
            )
        };
        let mut message = format!("{action}: {step}");
        if !shown.is_empty() {
            message.push_str(&format!("\n\n{detail}: {shown}{more}"));
        }
        let mut response = 0;
        let failed = unsafe {
            CFUserNotification::display_alert(
                CONFIRM_SECONDS,
                CAUTION_ALERT,
                None,
                None,
                None,
                Some(&CFString::from_str(&title)),
                Some(&CFString::from_str(&message)),
                Some(&CFString::from_str(refuse)),
                Some(&CFString::from_str(allow)),
                None,
                &mut response,
            )
        };
        match (failed, response & 0b11) {
            (0, ALTERNATE_BUTTON) => Answer::Yes,
            (0, NO_BUTTON) => Answer::TimedOut,
            _ => Answer::No,
        }
    }
}

impl MacScreen {
    pub fn new(folder: PathBuf) -> Self {
        let names: Vec<_> = ATTRIBUTES
            .iter()
            .map(|name| CFString::from_str(name))
            .collect();
        Self {
            folder,
            names: CFArray::from_retained_objects(&names),
            pictures: 0,
        }
    }

    fn front() -> Result<(CFRetained<AXUIElement>, i32), String> {
        let system = unsafe { AXUIElement::new_system_wide() };
        if let Some(app) = child(&system, "AXFocusedApplication") {
            if let Some(pid) = pid_of(&app) {
                return Ok((app, pid));
            }
        }
        let pid = NSWorkspace::sharedWorkspace()
            .frontmostApplication()
            .map(|app| app.processIdentifier())
            .ok_or("window_unavailable")?;
        Ok((unsafe { AXUIElement::new_application(pid) }, pid))
    }

    fn require_front(pid: i32) -> Result<(), String> {
        if Self::front()?.1 == pid {
            Ok(())
        } else {
            Err("stale_target".into())
        }
    }

    fn values(&self, element: &AXUIElement) -> Option<Vec<CFRetained<CFType>>> {
        let mut values: *const CFArray = std::ptr::null();
        let names: &CFArray = (*self.names).as_ref();
        let error = unsafe {
            element.copy_multiple_attribute_values(
                names,
                AXCopyMultipleAttributeOptions(0),
                NonNull::from(&mut values),
            )
        };
        if error != AXError::Success {
            return None;
        }
        let values = unsafe {
            CFRetained::from_raw(NonNull::new(values.cast_mut())?.cast::<CFArray<CFType>>())
        };
        let values = values.to_vec();
        (values.len() == ATTRIBUTES.len()).then_some(values)
    }

    fn window_number(window: &Window<Handle>) -> Option<i64> {
        let options =
            CGWindowListOption::OptionOnScreenOnly | CGWindowListOption::ExcludeDesktopElements;
        let list = CGWindowListCopyWindowInfo(options, 0)?;
        let list: CFRetained<CFArray<CFDictionary>> = unsafe { CFRetained::cast_unchecked(list) };
        list.iter().find_map(|info| {
            let number = |key: &str| entry(&info, key)?.downcast_ref::<CFNumber>()?.as_i64();
            if number("kCGWindowOwnerPID")? != i64::from(window.pid) {
                return None;
            }
            let bounds = entry(&info, "kCGWindowBounds")?;
            let bounds = bounds.downcast_ref::<CFDictionary>()?;
            let side = |key: &str| entry(bounds, key)?.downcast_ref::<CFNumber>()?.as_f64();
            let close = |a: f64, b: f64| (a - b).abs() < 2.0;
            let same = close(side("X")?, window.frame.x)
                && close(side("Y")?, window.frame.y)
                && close(side("Width")?, window.frame.width)
                && close(side("Height")?, window.frame.height);
            if same {
                number("kCGWindowNumber")
            } else {
                None
            }
        })
    }

    fn picture_file(&mut self, window: &Window<Handle>) -> Result<PathBuf, String> {
        if !CGPreflightScreenCaptureAccess() {
            return Err("permission_missing".into());
        }
        let number = Self::window_number(window).ok_or("window_unavailable")?;
        self.pictures += 1;
        let file = self.folder.join(format!(
            "window-{}-{}.jpg",
            std::process::id(),
            self.pictures
        ));
        let path = file.to_str().ok_or("screenshot_unavailable")?;
        let taken = run(
            "/usr/sbin/screencapture",
            &["-x", "-o", "-t", "jpg", &format!("-l{number}"), path],
        ) && run("/usr/bin/sips", &["-Z", PICTURE_SIZE, path]);
        if taken {
            Ok(file)
        } else {
            let _ = std::fs::remove_file(&file);
            Err("screenshot_unavailable".into())
        }
    }

    fn post_key(code: u16, command: bool) -> Result<(), String> {
        for down in [true, false] {
            let event = CGEvent::new_keyboard_event(None, code, down).ok_or("input_unavailable")?;
            CGEvent::set_flags(
                Some(&event),
                if command {
                    CGEventFlags::MaskCommand
                } else {
                    CGEventFlags(0)
                },
            );
            CGEvent::post(CGEventTapLocation::HIDEventTap, Some(&event));
            std::thread::sleep(Duration::from_millis(12));
        }
        Ok(())
    }

    fn read_lines(file: &std::path::Path, area: Frame) -> Result<Vec<Element>, String> {
        autoreleasepool(|_| {
            let path = NSString::from_str(file.to_str().ok_or("ocr_unavailable")?);
            let request = VNRecognizeTextRequest::new();
            request.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
            let languages = [NSString::from_str("zh-Hans"), NSString::from_str("en-US")];
            request.setRecognitionLanguages(&NSArray::from_retained_slice(&languages));
            let options = NSDictionary::<NSString, AnyObject>::new();
            let handler = unsafe {
                VNImageRequestHandler::initWithURL_options(
                    VNImageRequestHandler::alloc(),
                    &NSURL::fileURLWithPath(&path),
                    &options,
                )
            };
            let base: &VNRequest = &request;
            handler
                .performRequests_error(&NSArray::from_slice(&[base]))
                .map_err(|_| "ocr_unavailable".to_string())?;
            let found = request.results().ok_or("ocr_unavailable")?;
            Ok(found
                .to_vec()
                .iter()
                .filter_map(|line| {
                    let text = line.topCandidates(1).firstObject()?.string().to_string();
                    let bounds = unsafe { line.boundingBox() };
                    Some(Element {
                        kind: "OCRText".into(),
                        text,
                        clickable: true,
                        enabled: true,
                        ocr: true,
                        frame: Frame {
                            x: area.x + bounds.origin.x * area.width,
                            y: area.y + (1.0 - bounds.origin.y - bounds.size.height) * area.height,
                            width: bounds.size.width * area.width,
                            height: bounds.size.height * area.height,
                        },
                        ..Default::default()
                    })
                })
                .collect())
        })
    }
}

impl Screen for MacScreen {
    type Handle = Handle;

    fn accessibility(&self) -> bool {
        unsafe { AXIsProcessTrusted() }
    }

    fn capture_allowed(&self) -> bool {
        CGPreflightScreenCaptureAccess()
    }

    fn locked(&self) -> bool {
        let Some(session) = CGSessionCopyCurrentDictionary() else {
            return true;
        };
        entry(&session, "CGSSessionScreenIsLocked")
            .and_then(|value| truth(&value))
            .unwrap_or(false)
    }

    fn read(&mut self) -> Result<Window<Handle>, String> {
        let (app, pid) = Self::front()?;
        if pid == std::process::id() as i32 {
            return Err("manual_control".into());
        }
        unsafe { app.set_messaging_timeout(1.0) };
        let yes: &CFType = CFBoolean::new(true).as_ref();
        unsafe { app.set_attribute_value(&CFString::from_str("AXManualAccessibility"), yes) };
        let window = child(&app, "AXFocusedWindow")
            .or_else(|| child(&app, "AXMainWindow"))
            .ok_or("window_unavailable")?;
        let area = element_frame(&window).ok_or("window_unavailable")?;
        let running = NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
            .ok_or("window_unavailable")?;
        let bundle = running
            .bundleIdentifier()
            .map(|id| id.to_string())
            .unwrap_or_else(|| format!("pid-{pid}"));
        let name = running
            .localizedName()
            .map(|name| name.to_string())
            .unwrap_or_else(|| bundle.clone());
        let title = attribute(&window, "AXTitle")
            .map(|title| text(&title))
            .unwrap_or_default();

        let mut elements = Vec::new();
        let mut has_password = false;
        let mut waiting = VecDeque::from([window]);
        let started = Instant::now();
        let mut visited = 0;
        while let Some(node) = waiting.pop_front() {
            visited += 1;
            if visited > MAX_VISITED
                || elements.len() >= MAX_ELEMENTS
                || started.elapsed() > READ_LIMIT
            {
                break;
            }
            let Some(values) = self.values(&node) else {
                continue;
            };
            let role = text(&values[0]);
            let subrole = text(&values[1]);
            if subrole == "AXSecureTextField" {
                has_password = true;
                continue;
            }
            if let Some(children) = values[12].downcast_ref::<CFArray>() {
                let children: &CFArray<AXUIElement> =
                    unsafe { &*(children as *const CFArray).cast() };
                waiting.extend(children.iter());
            }
            let Some(bounds) = frame(&values[10], &values[11]) else {
                continue;
            };
            let (x, y) = bounds.center();
            if bounds.width < 1.0 || bounds.height < 1.0 || !area.contains(x, y) {
                continue;
            }
            let editable = matches!(role.as_str(), "AXTextField" | "AXTextArea" | "AXComboBox");
            let clickable = PRESSABLE.contains(&role.as_str());
            let scrollable = role == "AXScrollArea";
            let checkable = matches!(role.as_str(), "AXCheckBox" | "AXRadioButton");
            let title = text(&values[2]);
            let value = text(&values[4]);
            let mut description = text(&values[3]);
            if description.is_empty() && title.is_empty() && value.is_empty() {
                description = text(&values[13]);
            }
            let shown = if editable || title.is_empty() {
                value
            } else {
                title
            };
            if !(editable || clickable || scrollable)
                && shown.trim().is_empty()
                && description.trim().is_empty()
            {
                continue;
            }
            elements.push((
                Element {
                    kind: role.trim_start_matches("AX").to_string(),
                    resource: text(&values[6]),
                    text: shown,
                    description,
                    hint: text(&values[5]),
                    frame: bounds,
                    editable,
                    search: subrole == "AXSearchField",
                    clickable,
                    scrollable,
                    enabled: truth(&values[7]).unwrap_or(true),
                    checked: if checkable { truth(&values[4]) } else { None },
                    selected: truth(&values[9]).unwrap_or(false),
                    focused: truth(&values[8]).unwrap_or(false),
                    ocr: false,
                },
                Some(Handle(node)),
            ));
        }
        Ok(Window {
            app: bundle,
            name,
            pid,
            id: format!("{pid}/{title}"),
            frame: area,
            has_password,
            elements,
        })
    }

    fn recognize(&mut self, window: &Window<Handle>) -> Result<Vec<Element>, String> {
        let file = self.picture_file(window)?;
        let lines = Self::read_lines(&file, window.frame);
        let _ = std::fs::remove_file(&file);
        lines
    }

    fn capture(&mut self, window: &Window<Handle>) -> Result<Picture, String> {
        let file = self.picture_file(window)?;
        let jpeg = std::fs::read(&file);
        let _ = std::fs::remove_file(&file);
        let jpeg = jpeg.map_err(|_| "screenshot_unavailable")?;
        let (width, height) = jpeg_size(&jpeg).ok_or("screenshot_unavailable")?;
        Ok(Picture {
            jpeg,
            width,
            height,
        })
    }

    fn activate(&mut self, pid: i32) -> Result<(), String> {
        let app = NSRunningApplication::runningApplicationWithProcessIdentifier(pid)
            .ok_or("stale_target")?;
        for _ in 0..20 {
            if Self::require_front(pid).is_ok() {
                std::thread::sleep(Duration::from_millis(150));
                return Ok(());
            }
            app.activateWithOptions(NSApplicationActivationOptions::empty());
            std::thread::sleep(Duration::from_millis(150));
        }
        Err("stale_target".into())
    }

    fn press(&mut self, handle: &Handle) -> Result<bool, String> {
        match unsafe { handle.0.perform_action(&CFString::from_str("AXPress")) } {
            AXError::Success => Ok(true),
            AXError::ActionUnsupported
            | AXError::NotImplemented
            | AXError::AttributeUnsupported => Ok(false),
            AXError::InvalidUIElement => Err("stale_target".into()),
            _ => Err("press_unconfirmed".into()),
        }
    }

    fn tap(&mut self, pid: i32, x: f64, y: f64) -> Result<(), String> {
        Self::require_front(pid)?;
        let system = unsafe { AXUIElement::new_system_wide() };
        let mut hit: *const AXUIElement = std::ptr::null();
        let error =
            unsafe { system.copy_element_at_position(x as f32, y as f32, NonNull::from(&mut hit)) };
        let hit = NonNull::new(hit.cast_mut()).map(|hit| unsafe { CFRetained::from_raw(hit) });
        if error != AXError::Success || hit.as_deref().and_then(pid_of) != Some(pid) {
            return Err("stale_target".into());
        }
        let point = CGPoint { x, y };
        for kind in [
            CGEventType::MouseMoved,
            CGEventType::LeftMouseDown,
            CGEventType::LeftMouseUp,
        ] {
            let event = CGEvent::new_mouse_event(None, kind, point, CGMouseButton::Left)
                .ok_or("input_unavailable")?;
            CGEvent::post(CGEventTapLocation::HIDEventTap, Some(&event));
            std::thread::sleep(Duration::from_millis(30));
        }
        Ok(())
    }

    fn type_text(
        &mut self,
        pid: i32,
        handle: &Handle,
        value: &str,
        append: bool,
    ) -> Result<(), String> {
        Self::require_front(pid)?;
        let field = &handle.0;
        let current = || {
            attribute(field, "AXValue")
                .map(|value| text(&value))
                .unwrap_or_default()
        };
        let yes: &CFType = CFBoolean::new(true).as_ref();
        unsafe { field.set_attribute_value(&CFString::from_str("AXFocused"), yes) };
        std::thread::sleep(Duration::from_millis(80));
        let expected = if append {
            format!("{}{value}", current())
        } else {
            value.to_string()
        };
        let written = CFString::from_str(&expected);
        let written: &CFType = (*written).as_ref();
        if unsafe { field.set_attribute_value(&CFString::from_str("AXValue"), written) }
            == AXError::Success
        {
            std::thread::sleep(Duration::from_millis(120));
            if current() == expected {
                return Ok(());
            }
        }
        let focused = attribute(field, "AXFocused")
            .and_then(|value| truth(&value))
            .unwrap_or(false);
        if !focused {
            let (x, y) = element_frame(field).ok_or("stale_target")?.center();
            self.tap(pid, x, y)?;
        }
        Self::require_front(pid)?;
        if append {
            Self::post_key(125, true)?;
        } else {
            Self::post_key(0, true)?;
            Self::post_key(51, false)?;
        }
        let units: Vec<char> = value.chars().collect();
        for part in units.chunks(10) {
            Self::require_front(pid)?;
            let part: Vec<u16> = part.iter().collect::<String>().encode_utf16().collect();
            for down in [true, false] {
                let event =
                    CGEvent::new_keyboard_event(None, 0, down).ok_or("input_unavailable")?;
                CGEvent::set_flags(Some(&event), CGEventFlags(0));
                unsafe {
                    CGEvent::keyboard_set_unicode_string(
                        Some(&event),
                        part.len() as _,
                        part.as_ptr(),
                    )
                };
                CGEvent::post(CGEventTapLocation::HIDEventTap, Some(&event));
            }
            std::thread::sleep(Duration::from_millis(12));
        }
        std::thread::sleep(Duration::from_millis(120));
        let found = current();
        if found.is_empty() || found.trim_end() == expected.trim_end() {
            Ok(())
        } else {
            Err("text_unconfirmed".into())
        }
    }

    fn key(&mut self, pid: i32, key: &str) -> Result<(), String> {
        let (code, command) = key_code(key).ok_or("invalid_arguments")?;
        Self::require_front(pid)?;
        Self::post_key(code, command)
    }

    fn scroll(&mut self, pid: i32, x: f64, y: f64, forward: bool) -> Result<(), String> {
        Self::require_front(pid)?;
        let point = CGPoint { x, y };
        let moved =
            CGEvent::new_mouse_event(None, CGEventType::MouseMoved, point, CGMouseButton::Left)
                .ok_or("input_unavailable")?;
        CGEvent::post(CGEventTapLocation::HIDEventTap, Some(&moved));
        for _ in 0..4 {
            let event = CGEvent::new_scroll_wheel_event2(
                None,
                CGScrollEventUnit::Line,
                1,
                if forward { -5 } else { 5 },
                0,
                0,
            )
            .ok_or("input_unavailable")?;
            CGEvent::post(CGEventTapLocation::HIDEventTap, Some(&event));
            std::thread::sleep(Duration::from_millis(25));
        }
        Ok(())
    }

    fn apps(&mut self, query: &str) -> Vec<App> {
        autoreleasepool(|_| {
            let files = NSFileManager::defaultManager();
            let mut folders: Vec<PathBuf> = [
                "/Applications",
                "/Applications/Utilities",
                "/System/Applications",
                "/System/Applications/Utilities",
            ]
            .into_iter()
            .map(PathBuf::from)
            .collect();
            folders.extend(
                std::env::var_os("HOME").map(|home| PathBuf::from(home).join("Applications")),
            );
            let mut found: Vec<App> = folders
                .iter()
                .filter_map(|folder| std::fs::read_dir(folder).ok())
                .flatten()
                .flatten()
                .map(|entry| entry.path())
                .filter(|path| path.extension().is_some_and(|extension| extension == "app"))
                .filter_map(|path| {
                    let full = NSString::from_str(path.to_str()?);
                    let label = files
                        .displayNameAtPath(&full)
                        .to_string()
                        .trim_end_matches(".app")
                        .to_string();
                    let package = NSBundle::bundleWithPath(&full)?
                        .bundleIdentifier()?
                        .to_string();
                    let file = path.file_stem()?.to_string_lossy().to_lowercase();
                    let matches = [label.to_lowercase(), package.to_lowercase(), file]
                        .iter()
                        .any(|name| name.contains(query));
                    matches.then_some(App { label, package })
                })
                .collect();
            found.sort_by_key(|app| app.label.to_lowercase());
            found
        })
    }

    fn launch(&mut self, package: &str) -> Result<(), String> {
        if run("/usr/bin/open", &["-b", package]) {
            Ok(())
        } else {
            Err("app_not_found".into())
        }
    }

    fn pause(&mut self, milliseconds: u64) {
        std::thread::sleep(Duration::from_millis(milliseconds));
    }
}
