//! Call-scoped access to synchronous embedded formatting.

use std::{marker::PhantomData, num::NonZeroU32};

/// A fragment and virtual filename to be formatted by the host.
pub struct EmbeddedRequest<'a> {
    pub source: &'a str,
    pub filename: &'a str,
    pub line_width: Option<NonZeroU32>,
}

/// Host access borrowed only for the current formatter invocation.
///
/// Obtain this through a `host: &bridge::Host<'_>` formatter parameter.
/// This capability is not available to configuration decoders.
pub struct Host<'call> {
    _call: PhantomData<&'call mut ()>,
    _not_send: PhantomData<*mut ()>,
}

impl<'call> Host<'call> {
    /// Used only by generated formatter endpoint bodies.
    ///
    /// # Safety
    /// The caller must be executing a formatter body after decoding its request
    /// and configuration. The capability must not outlive that invocation.
    #[doc(hidden)]
    pub unsafe fn __for_call(_source: &'call str) -> Self {
        Self {
            _call: PhantomData,
            _not_send: PhantomData,
        }
    }

    /// Returns None when the host declines to replace the fragment.
    #[cfg(feature = "host-formatting")]
    pub fn format_embedded(&self, request: EmbeddedRequest<'_>) -> Result<Option<String>, String> {
        if request.filename.is_empty() {
            return Err("embedded filename must not be empty".into());
        }

        #[cfg(target_arch = "wasm32")]
        {
            wasm_fmt_wit::bindings::wasm_fmt::bridge::host::format_embedded(
                request.source,
                request.filename,
                request.line_width.map(NonZeroU32::get),
            )
        }
        #[cfg(not(target_arch = "wasm32"))]
        {
            Err("embedded host imports require a wasm32 guest".into())
        }
    }
}
