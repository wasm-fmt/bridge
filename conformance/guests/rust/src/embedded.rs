//! Exercise the same typed formatter API under the JS host and a component host.

use bridge::{FormatResult, TextEdit};
use std::{num::NonZeroU32, ops::Range};

#[bridge::config]
#[derive(Default)]
struct Prefix(String);

impl bridge::Config for Prefix {
    fn decode(bytes: &[u8]) -> bridge::Result<Self> {
        String::from_utf8(bytes.to_owned())
            .map(Self)
            .map_err(|err| err.to_string())
    }
}

#[bridge::formatter]
fn format(
    source: &str,
    filename: Option<&str>,
    config: Option<&Prefix>,
    ranges: Option<&[Range<u32>]>,
    host: &bridge::Host<'_>,
) -> bridge::Result<FormatResult> {
    assert_ne!(source, "__trap", "requested child trap");
    if let Some(ranges) = ranges {
        let prefix = config.map_or("", |prefix| &prefix.0);
        let edits = ranges.iter().map(|range| TextEdit {
            range: range.clone(),
            text: prefix.to_owned(),
        });
        return Ok(FormatResult::PartialUpdate(edits.collect()));
    }
    match filename {
        Some("embedded") => Ok(host
            .format_embedded(bridge::EmbeddedRequest {
                source,
                filename: "embedded.py",
                line_width: NonZeroU32::new(60),
            })?
            .map_or(FormatResult::Unchanged, FormatResult::FullUpdate)),
        Some("trap") => panic!("requested trap"),
        Some("error") => Err("guest error".into()),
        Some("has-config") => Ok(FormatResult::FullUpdate(config.is_some().to_string())),
        Some("invalid-edit") => Ok(FormatResult::PartialUpdate(vec![TextEdit {
            range: 1..2,
            text: "x".into(),
        }])),
        _ => Ok(match config {
            Some(prefix) => FormatResult::FullUpdate(format!("{}{source}", prefix.0)),
            None => FormatResult::Unchanged,
        }),
    }
}
