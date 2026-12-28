use serde_json::{json, Value};
use std::io::{BufRead, BufReader, Read, Write};
use std::os::fd::AsRawFd;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, PermissionsExt};
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

const MAX_REQUEST: u64 = 256 * 1024;
const MAX_CLIENTS: usize = 8;

pub fn socket_path(home: &Path) -> PathBuf {
    home.join(".alook")
        .join("screen-control")
        .join("control.sock")
}

pub struct Server {
    path: PathBuf,
    stopped: Arc<AtomicBool>,
}

impl Drop for Server {
    fn drop(&mut self) {
        self.stopped.store(true, Ordering::SeqCst);
        let _ = UnixStream::connect(&self.path);
        let _ = std::fs::remove_file(&self.path);
    }
}

fn user() -> u32 {
    unsafe { libc::getuid() }
}

#[cfg(not(target_os = "linux"))]
fn peer(stream: &UnixStream) -> Option<u32> {
    let (mut uid, mut gid) = (0, 0);
    (unsafe { libc::getpeereid(stream.as_raw_fd(), &mut uid, &mut gid) } == 0).then_some(uid)
}

#[cfg(target_os = "linux")]
fn peer(stream: &UnixStream) -> Option<u32> {
    let mut credentials = libc::ucred {
        pid: 0,
        uid: 0,
        gid: 0,
    };
    let mut size = std::mem::size_of::<libc::ucred>() as libc::socklen_t;
    let read = unsafe {
        libc::getsockopt(
            stream.as_raw_fd(),
            libc::SOL_SOCKET,
            libc::SO_PEERCRED,
            (&mut credentials as *mut libc::ucred).cast(),
            &mut size,
        )
    };
    (read == 0).then_some(credentials.uid)
}

fn private_folder(folder: &Path) -> std::io::Result<()> {
    if let Some(parent) = folder.parent() {
        std::fs::create_dir_all(parent)?;
    }
    match std::fs::DirBuilder::new().mode(0o700).create(folder) {
        Err(error) if error.kind() != std::io::ErrorKind::AlreadyExists => return Err(error),
        _ => {}
    }
    let found = std::fs::symlink_metadata(folder)?;
    if !found.is_dir() || found.uid() != user() {
        return Err(std::io::Error::other(
            "the screen control folder belongs to someone else",
        ));
    }
    std::fs::set_permissions(folder, std::fs::Permissions::from_mode(0o700))
}

fn answer(mut stream: UnixStream, call: &dyn Fn(&Value) -> Value) -> std::io::Result<()> {
    stream.set_read_timeout(Some(Duration::from_secs(5)))?;
    stream.set_write_timeout(Some(Duration::from_secs(10)))?;
    let mut line = String::new();
    let read = BufReader::new((&stream).take(MAX_REQUEST)).read_line(&mut line);
    let reply = match read {
        Ok(_) if line.ends_with('\n') => match serde_json::from_str::<Value>(&line) {
            Ok(request) if request.is_object() => call(&request),
            _ => json!({ "error": "invalid_request" }),
        },
        _ => json!({ "error": "invalid_request" }),
    };
    stream.write_all(format!("{reply}\n").as_bytes())
}

/// Accepts one JSON line per connection, from processes of the same user only.
pub fn serve(
    path: PathBuf,
    call: Arc<dyn Fn(&Value) -> Value + Send + Sync>,
) -> std::io::Result<Server> {
    private_folder(
        path.parent()
            .ok_or_else(|| std::io::Error::other("no folder"))?,
    )?;
    if UnixStream::connect(&path).is_ok() {
        return Err(std::io::Error::other("screen control is already running"));
    }
    match std::fs::remove_file(&path) {
        Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    let listener = UnixListener::bind(&path)?;
    std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600))?;
    let stopped = Arc::new(AtomicBool::new(false));
    let ended = stopped.clone();
    std::thread::Builder::new()
        .name("screen-control".into())
        .spawn(move || {
            let clients = Arc::new(AtomicUsize::new(0));
            for stream in listener.incoming() {
                if ended.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(stream) = stream else { continue };
                if peer(&stream) != Some(user()) || clients.load(Ordering::SeqCst) >= MAX_CLIENTS {
                    continue;
                }
                clients.fetch_add(1, Ordering::SeqCst);
                let (call, clients) = (call.clone(), clients.clone());
                std::thread::spawn(move || {
                    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                        answer(stream, call.as_ref())
                    }));
                    clients.fetch_sub(1, Ordering::SeqCst);
                });
            }
        })?;
    Ok(Server { path, stopped })
}
