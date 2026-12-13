//! Map the WIT formatter interface to the selected Rust endpoint.

use std::marker::PhantomData;

use wasm_fmt_wit::bindings::exports::wasm_fmt::bridge::formatter as wit;

use crate::{
    Config, FormatResult, Result,
    endpoint::{ConfigMode, Formatter, Route},
    formatter::{validate_partial_update, validate_range},
};

pub struct Component<E>(PhantomData<E>);

pub struct Registered<C>(C);

impl<C: Config> wit::GuestConfig for Registered<C> {}

impl<E: Formatter> wit::Guest for Component<E> {
    type Config = Registered<E::Config>;

    fn register_config(bytes: Vec<u8>) -> Result<wit::Config> {
        let decoded = E::Config::decode(&bytes)?;
        Ok(wit::Config::new(Registered(decoded)))
    }

    fn format(req: wit::Request<'_>) -> Result<wit::Update> {
        let route = if req.ranges.is_some() {
            E::RANGED
        } else {
            Route::new::<E>()
        };
        route.invoke(req)
    }
}

impl<C: Config> Route<C> {
    fn invoke(self, req: wit::Request<'_>) -> Result<wit::Update> {
        let ranges = match req.ranges {
            None => None,
            Some(spans) => {
                let mut ranges = Vec::with_capacity(spans.len());
                for (index, span) in spans.into_iter().enumerate() {
                    validate_range(&req.source, index, span.start, span.end)?;
                    ranges.push(span.start..span.end);
                }
                Some(ranges)
            }
        };
        self.ranges.validate(ranges.as_deref())?;

        let owned;
        let config = match req.config {
            Some(wit::Settings::Registered(ref handle)) => Some(&handle.get::<Registered<C>>().0),
            Some(wit::Settings::Inline(bytes)) => {
                owned = C::decode(&bytes)?;
                Some(&owned)
            }
            None => match self.config {
                ConfigMode::Default(default) => {
                    owned = default();
                    Some(&owned)
                }
                ConfigMode::Optional | ConfigMode::Unsupported => None,
            },
        };
        let result = (self.format)(
            &req.source,
            req.filename.as_deref(),
            config,
            ranges.as_deref(),
        );
        update(&req.source, result)
    }
}

fn update(source: &str, result: FormatResult) -> Result<wit::Update> {
    match result {
        FormatResult::Unchanged => Ok(wit::Update::Unchanged),
        FormatResult::FullUpdate(text) => Ok(wit::Update::Full(text)),
        FormatResult::Error(error) => Err(error),
        FormatResult::PartialUpdate(edits) => {
            validate_partial_update(source, &edits)?;
            let edits = edits.into_iter().map(|edit| wit::Edit {
                span: wit::ByteRange {
                    start: edit.range.start,
                    end: edit.range.end,
                },
                text: edit.text,
            });
            Ok(wit::Update::Edits(edits.collect()))
        }
    }
}
