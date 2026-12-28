mod engine;
#[cfg(any(target_os = "macos", test))]
mod image;
mod model;
mod policy;
#[cfg(unix)]
mod server;

#[cfg(target_os = "macos")]
mod native;

pub use engine::{Answer, Engine, Owner};
pub use model::{App, Element, Frame, Picture, Screen, Window};
#[cfg(target_os = "macos")]
pub use native::{request_permissions, MacOwner, MacScreen};
#[cfg(unix)]
pub use server::{serve, socket_path, Server};
