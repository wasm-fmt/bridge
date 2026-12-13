//! Typed formatter functions for the wasm-fmt component interface.

mod component;
mod endpoint;
mod formatter;
mod host;

pub use formatter::*;
pub use host::{EmbeddedRequest, Host};

#[doc(hidden)]
pub use endpoint::{ConfigMode, RangesMode};

/// Implementation details used by the matching procedural macro crate.
#[doc(hidden)]
pub mod __private {
    pub use crate::component::Component;
    pub use crate::endpoint::{Endpoint, Fallback, FormatFn, Formatter, GuestConfig, Route};
    pub use wasm_fmt_wit::bindings;
}
