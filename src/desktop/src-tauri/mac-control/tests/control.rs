use alook_mac_control::*;
use serde_json::{json, Value};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

#[derive(Default)]
struct World {
    app: String,
    elements: Vec<Element>,
    log: Vec<String>,
    locked: bool,
    fail_read_after: bool,
}

#[derive(Clone, Default)]
struct Fake(Arc<Mutex<World>>);

fn element(kind: &str, text: &str, x: f64) -> Element {
    Element {
        kind: kind.into(),
        text: text.into(),
        frame: Frame {
            x,
            y: 10.0,
            width: 40.0,
            height: 20.0,
        },
        enabled: true,
        clickable: kind == "Button",
        editable: kind == "TextArea" || kind == "Search",
        search: kind == "Search",
        focused: kind == "TextArea" || kind == "Search",
        ..Default::default()
    }
}

impl Screen for Fake {
    type Handle = String;
    fn accessibility(&self) -> bool {
        true
    }
    fn capture_allowed(&self) -> bool {
        true
    }
    fn locked(&self) -> bool {
        self.0.lock().unwrap().locked
    }
    fn read(&mut self) -> Result<Window<String>, String> {
        let world = self.0.lock().unwrap();
        if world.fail_read_after && !world.log.is_empty() {
            return Err("window_unavailable".into());
        }
        Ok(Window {
            app: world.app.clone(),
            name: "Chat".into(),
            pid: 7,
            id: "1".into(),
            has_password: false,
            frame: Frame {
                x: 0.0,
                y: 0.0,
                width: 400.0,
                height: 200.0,
            },
            elements: world
                .elements
                .iter()
                .map(|e| (e.clone(), Some(e.text.clone())))
                .collect(),
        })
    }
    fn recognize(&mut self, _: &Window<String>) -> Result<Vec<Element>, String> {
        Ok(vec![])
    }
    fn capture(&mut self, _: &Window<String>) -> Result<Picture, String> {
        Ok(Picture {
            jpeg: vec![1, 2, 3],
            width: 800,
            height: 400,
        })
    }
    fn activate(&mut self, _: i32) -> Result<(), String> {
        Ok(())
    }
    fn press(&mut self, handle: &String) -> Result<bool, String> {
        self.0.lock().unwrap().log.push(format!("press {handle}"));
        Ok(true)
    }
    fn tap(&mut self, _: i32, x: f64, y: f64) -> Result<(), String> {
        self.0.lock().unwrap().log.push(format!("tap {x},{y}"));
        Ok(())
    }
    fn type_text(&mut self, _: i32, _: &String, text: &str, _: bool) -> Result<(), String> {
        self.0.lock().unwrap().log.push(format!("type {text}"));
        Ok(())
    }
    fn key(&mut self, _: i32, key: &str) -> Result<(), String> {
        self.0.lock().unwrap().log.push(format!("key {key}"));
        Ok(())
    }
    fn scroll(&mut self, _: i32, _: f64, _: f64, _: bool) -> Result<(), String> {
        Ok(())
    }
    fn apps(&mut self, _: &str) -> Vec<App> {
        vec![]
    }
    fn launch(&mut self, _: &str) -> Result<(), String> {
        Ok(())
    }
    fn pause(&mut self, _: u64) {}
}

type Asked = Arc<Mutex<Vec<(String, String)>>>;
struct Person {
    answer: Answer,
    asked: Asked,
    during: Box<dyn Fn() + Send + Sync>,
}
impl Owner for Person {
    fn confirm(&self, _: &str, step: &str, content: &str) -> Answer {
        self.asked
            .lock()
            .unwrap()
            .push((step.into(), content.into()));
        (self.during)();
        self.answer
    }
}

struct Test {
    world: Fake,
    engine: Engine<Fake>,
    asked: Asked,
    on: Arc<AtomicBool>,
}

fn chat(answer: Answer, during: impl Fn(&Fake) + Send + Sync + 'static) -> Test {
    let world = Fake::default();
    {
        let mut inner = world.0.lock().unwrap();
        inner.app = "com.example.chat".into();
        inner.elements = vec![
            element("TextArea", "晚上见", 0.0),
            element("Button", "发送", 100.0),
            element("Button", "表情", 200.0),
            element("Text", "张三", 300.0),
            element("Button", "", 350.0),
        ];
    }
    let (asked, on) = (Asked::default(), Arc::new(AtomicBool::new(true)));
    let seen = world.clone();
    let person = Person {
        answer,
        asked: asked.clone(),
        during: Box::new(move || during(&seen)),
    };
    Test {
        engine: Engine::new(world.clone(), Arc::new(person), on.clone()),
        world,
        asked,
        on,
    }
}

impl Test {
    fn call(&self, tool: &str, args: Value) -> Value {
        self.engine
            .call(&json!({ "tool": tool, "arguments": args }))
    }
    fn id(&self, text: &str) -> String {
        let page = self.call("screen_read", json!({}));
        let node = page["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .find(|node| node["text"].as_str().unwrap_or("") == text)
            .unwrap();
        node["id"].as_str().unwrap().to_string()
    }
    fn log(&self) -> Vec<String> {
        self.world.0.lock().unwrap().log.clone()
    }
}

#[test]
fn sends_only_after_the_owner_agrees_and_shows_the_text() {
    let test = chat(Answer::Yes, |_| {});
    let result = test.call("click", json!({ "id": test.id("发送") }));
    assert_eq!(result["confirmed"], true);
    assert_eq!(
        *test.asked.lock().unwrap(),
        vec![("发送".to_string(), "晚上见".to_string())]
    );
    assert_eq!(test.log(), ["press 发送"]);

    for (answer, error) in [
        (Answer::No, "user_declined"),
        (Answer::TimedOut, "confirmation_timed_out"),
    ] {
        let test = chat(answer, |_| {});
        assert_eq!(
            test.call("click", json!({ "id": test.id("发送") }))["error"],
            error
        );
        assert!(test.log().is_empty());
    }
}

#[test]
fn ordinary_presses_do_not_ask_but_nameless_ones_with_a_draft_do() {
    let test = chat(Answer::No, |_| {});
    assert!(test
        .call("click", json!({ "id": test.id("表情") }))
        .get("error")
        .is_none());
    assert!(test.asked.lock().unwrap().is_empty());
    assert_eq!(
        test.call("click", json!({ "id": test.id("") }))["error"],
        "user_declined"
    );
    assert_eq!(test.log(), ["press 表情"]);
}

#[test]
fn a_changed_screen_cancels_the_approval() {
    let test = chat(Answer::Yes, |world| {
        world.0.lock().unwrap().elements[0].text = "别来了".into()
    });
    assert_eq!(
        test.call("click", json!({ "id": test.id("发送") }))["error"],
        "stale_target"
    );
    assert!(test.log().is_empty());
}

#[test]
fn stopping_while_asking_wins_over_a_yes() {
    let on = Arc::new(Mutex::new(None::<Arc<AtomicBool>>));
    let switch = on.clone();
    let test = chat(Answer::Yes, move |_| {
        switch
            .lock()
            .unwrap()
            .as_ref()
            .unwrap()
            .store(false, Ordering::SeqCst)
    });
    *on.lock().unwrap() = Some(test.on.clone());
    assert_eq!(
        test.call("click", json!({ "id": test.id("发送") }))["error"],
        "control_stopped"
    );
    assert!(test.log().is_empty());
    assert_eq!(
        test.call("screen_read", json!({}))["error"],
        "control_disabled"
    );
}

#[test]
fn enter_and_submit_ask_but_search_does_not() {
    let test = chat(Answer::No, |_| {});
    assert_eq!(
        test.call("screen_key", json!({ "key": "enter" }))["error"],
        "user_declined"
    );
    assert_eq!(
        test.call("input", json!({ "text": "好", "submit": true }))["error"],
        "user_declined"
    );
    assert_eq!(
        test.call("input", json!({ "text": "好\n" }))["error"],
        "user_declined"
    );
    assert_eq!(
        test.call("screen_key", json!({ "key": "cmd+q" }))["error"],
        "invalid_arguments"
    );
    assert!(test
        .call("input", json!({ "text": "好" }))
        .get("error")
        .is_none());
    test.world.0.lock().unwrap().elements[0] = element("Search", "", 0.0);
    assert!(test
        .call("input", json!({ "text": "天气", "submit": true }))
        .get("error")
        .is_none());
    assert_eq!(test.log(), ["type 好", "type 天气", "key enter"]);
}

#[test]
fn points_map_to_the_window_and_follow_the_same_rules() {
    let test = chat(Answer::No, |_| {});
    let point = |x: i64, description: &str, app: &str| json!({ "x": x, "y": 40, "width": 800, "height": 400, "package": app, "description": description });
    assert_eq!(
        test.call("tap_point", point(240, "blue arrow", "com.example.chat"))["error"],
        "user_declined"
    );
    assert!(test
        .call("tap_point", point(440, "smile", "com.example.chat"))
        .get("error")
        .is_none());
    assert_eq!(
        test.call("tap_point", point(440, "smile", "com.example.other"))["error"],
        "stale_target"
    );
    assert_eq!(test.log(), ["tap 220,20"]);
}

#[test]
fn an_unreadable_result_is_reported_as_unknown() {
    let test = chat(Answer::Yes, |_| {});
    let id = test.id("发送");
    test.world.0.lock().unwrap().fail_read_after = true;
    let result = test.call("click", json!({ "id": id }));
    assert_eq!(
        (&result["error"], &result["confirmed"]),
        (&json!("result_unknown"), &json!(true))
    );
}

#[test]
fn password_apps_locked_screens_and_repeated_calls_are_refused() {
    let test = chat(Answer::Yes, |_| {});
    let once = json!({ "tool": "screen_read", "callId": "a" });
    assert!(test.engine.call(&once).get("error").is_none());
    assert_eq!(test.engine.call(&once)["error"], "duplicate_call");
    assert_eq!(
        test.call("click", json!({ "id": "m999" }))["error"],
        "stale_target"
    );
    assert_eq!(
        test.call("app_start", json!({ "package": "a b" }))["error"],
        "invalid_arguments"
    );
    test.world.0.lock().unwrap().app = "com.apple.SecurityAgent".into();
    assert_eq!(
        test.call("screen_read", json!({}))["error"],
        "manual_control"
    );
    test.world.0.lock().unwrap().locked = true;
    assert_eq!(test.call("screen_read", json!({}))["error"], "locked");
}

#[cfg(unix)]
#[test]
fn the_socket_is_private_and_survives_bad_requests() {
    use std::io::{Read, Write};
    use std::os::unix::{fs::PermissionsExt, net::UnixStream};
    let home = std::env::temp_dir().join(format!("alook-control-{}", std::process::id()));
    let path = socket_path(&home);
    let server = serve(
        path.clone(),
        Arc::new(|request: &Value| json!({ "tool": request["tool"] })),
    )
    .unwrap();
    let ask = |text: &[u8]| {
        let mut stream = UnixStream::connect(&path).unwrap();
        stream.write_all(text).unwrap();
        stream.shutdown(std::net::Shutdown::Write).unwrap();
        let mut reply = String::new();
        stream.read_to_string(&mut reply).unwrap();
        serde_json::from_str::<Value>(&reply).unwrap()
    };
    assert_eq!(ask(b"nonsense\n")["error"], "invalid_request");
    assert_eq!(ask(b"{\"tool\":\"cut")["error"], "invalid_request");
    assert_eq!(ask(b"{\"tool\":\"status\"}\n")["tool"], "status");
    let mode =
        |path: &std::path::Path| std::fs::metadata(path).unwrap().permissions().mode() & 0o777;
    assert_eq!((mode(&path), mode(path.parent().unwrap())), (0o600, 0o700));
    assert!(serve(path.clone(), Arc::new(|_: &Value| json!({}))).is_err());
    drop(server);
    assert!(!path.exists());
    serve(path, Arc::new(|_: &Value| json!({}))).unwrap();
    std::fs::remove_dir_all(home).unwrap();
}
