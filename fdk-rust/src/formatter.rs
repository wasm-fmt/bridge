use std::{fmt::Display, ops::Range};

pub use wasm_fmt_fdk_macros::{config, formatter};

/// Formatter endpoint result with a string error by default.
///
/// A custom error type may be supplied as the second parameter when it
/// implements [`Display`].
pub type Result<T, E = String> = std::result::Result<T, E>;

/// Decodes formatter-owned configuration bytes into a native config value.
///
/// Bridge does not prescribe an encoding. Implementations may use JSON, TOML,
/// a custom binary format, or treat the bytes as their native representation.
/// Custom endpoint config types must also be annotated with [`config`]. The
/// attribute marks the guest's concrete configuration type. The formatter
/// chooses the encoding. Registered bytes are decoded eagerly by [`Config::decode`]
/// and the resource owns the decoded value until the host drops it.
pub trait Config: Sized + Send + 'static {
    fn decode(bytes: &[u8]) -> Result<Self, String>;
}

/// Internal config type used for formatter functions without a `config` parameter.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct NoConfig;

impl Config for NoConfig {
    fn decode(_bytes: &[u8]) -> Result<Self, String> {
        Err("formatter does not support configuration".to_string())
    }
}

impl Config for () {
    fn decode(bytes: &[u8]) -> Result<Self, String> {
        if bytes.is_empty() {
            return Ok(());
        }

        Err("unit config must be empty".to_string())
    }
}

impl Config for String {
    fn decode(bytes: &[u8]) -> Result<Self, String> {
        std::str::from_utf8(bytes)
            .map(str::to_owned)
            .map_err(|err| format!("config must be valid UTF-8: {err}"))
    }
}

impl Config for Vec<u8> {
    fn decode(bytes: &[u8]) -> Result<Self, String> {
        Ok(bytes.to_vec())
    }
}

/// A UTF-8 text replacement against byte offsets in the original source.
///
/// Partial updates must be ordered, non-overlapping, in bounds, and aligned to
/// UTF-8 character boundaries.
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TextEdit {
    pub range: Range<u32>,
    pub text: String,
}

/// The formatter's explicit result.
///
/// Bridge trusts the selected variant. In particular, a [`FullUpdate`](Self::FullUpdate)
/// remains a full update even when its text equals the source, and an empty
/// [`PartialUpdate`](Self::PartialUpdate) remains a partial update.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum FormatResult {
    Unchanged,
    FullUpdate(String),
    PartialUpdate(Vec<TextEdit>),
    Error(String),
}

/// Converts a formatter function's return value into an explicit result.
pub trait IntoFormatResult {
    fn into_format_result(self) -> FormatResult;
}

impl IntoFormatResult for String {
    fn into_format_result(self) -> FormatResult {
        FormatResult::FullUpdate(self)
    }
}

impl IntoFormatResult for FormatResult {
    fn into_format_result(self) -> FormatResult {
        self
    }
}

impl<T, E> IntoFormatResult for Result<T, E>
where
    T: IntoFormatResult,
    E: Display,
{
    fn into_format_result(self) -> FormatResult {
        match self {
            Ok(value) => value.into_format_result(),
            Err(error) => FormatResult::Error(error.to_string()),
        }
    }
}

pub(crate) fn validate_range(
    source: &str,
    index: usize,
    start: u32,
    end: u32,
) -> Result<(), String> {
    if start > end {
        return Err(format!("range {index} is inverted: {start}..{end}"));
    }

    let start_index = usize::try_from(start)
        .map_err(|_| format!("range {index} start {start} cannot be represented by this guest"))?;
    let end_index = usize::try_from(end)
        .map_err(|_| format!("range {index} end {end} cannot be represented by this guest"))?;
    if end_index > source.len() {
        return Err(format!(
            "range {index} {start}..{end} exceeds source length {}",
            source.len()
        ));
    }
    if !source.is_char_boundary(start_index) {
        return Err(format!(
            "range {index} start {start} is not a UTF-8 boundary"
        ));
    }
    if !source.is_char_boundary(end_index) {
        return Err(format!("range {index} end {end} is not a UTF-8 boundary"));
    }

    Ok(())
}

pub(crate) fn validate_partial_update(source: &str, edits: &[TextEdit]) -> Result<(), String> {
    let mut previous_range: Option<Range<u32>> = None;

    for (index, edit) in edits.iter().enumerate() {
        let start = edit.range.start;
        let end = edit.range.end;

        if start > end {
            return Err(format!(
                "partial edit {index} has an inverted range {start}..{end}"
            ));
        }
        let start_index = usize::try_from(start).map_err(|_| {
            format!("partial edit {index} start {start} cannot be represented by this guest")
        })?;
        let end_index = usize::try_from(end).map_err(|_| {
            format!("partial edit {index} end {end} cannot be represented by this guest")
        })?;
        if end_index > source.len() {
            return Err(format!(
                "partial edit {index} range {start}..{end} exceeds source length {}",
                source.len()
            ));
        }
        if !source.is_char_boundary(start_index) {
            return Err(format!(
                "partial edit {index} start {start} is not a UTF-8 boundary"
            ));
        }
        if !source.is_char_boundary(end_index) {
            return Err(format!(
                "partial edit {index} end {end} is not a UTF-8 boundary"
            ));
        }

        if let Some(previous_range) = previous_range {
            if start < previous_range.start {
                return Err(format!("partial edit {index} is out of order"));
            }
            if start < previous_range.end {
                return Err(format!("partial edit {index} overlaps the previous edit"));
            }
        }

        previous_range = Some(edit.range.clone());
    }

    Ok(())
}
