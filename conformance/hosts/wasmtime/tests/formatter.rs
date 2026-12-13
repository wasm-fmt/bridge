mod common;

use common::Fixture;
use wasmtime::{Store, StoreLimits, component::Linker};

wasmtime::component::bindgen!({
    path: "../../../wit",
    world: "plugin",
    additional_derives: [PartialEq],
});

use exports::wasm_fmt::bridge::formatter::{ByteRange, Edit, Guest, Request, Settings, Update};

static FIXTURES: [Fixture; 2] = [Fixture::new("rust"), Fixture::new("go")];

fn guests() -> impl Iterator<Item = (Guest, Store<StoreLimits>)> {
    FIXTURES.iter().map(|fixture| {
        let component = fixture.component();
        let engine = component.engine();
        let mut store = Store::new(engine, common::limits());
        store.limiter(|limits| limits);
        let plugin = Plugin::instantiate(&mut store, component, &Linker::new(engine)).unwrap();
        (plugin.wasm_fmt_bridge_formatter().clone(), store)
    })
}

fn request(source: impl Into<String>, mode: &str) -> Request {
    Request {
        source: source.into(),
        filename: Some(mode.into()),
        config: None,
        ranges: None,
    }
}

fn edit(start: u32, end: u32, text: &str) -> Edit {
    Edit {
        span: ByteRange { start, end },
        text: text.into(),
    }
}

#[test]
fn preserves_update_variants_even_when_the_text_is_identical() {
    for (api, mut store) in guests() {
        for (mode, expected) in [
            ("full", Update::Full("SAME".into())),
            ("identical-full", Update::Full("same".into())),
            ("unchanged", Update::Unchanged),
            ("empty", Update::Edits(vec![])),
        ] {
            let result = api.call_format(&mut store, &request("same", mode)).unwrap();
            assert_eq!(result, Ok(expected), "{mode}");
        }
    }
}

#[test]
fn returns_ordered_edits_in_original_utf8_bytes() {
    for (api, mut store) in guests() {
        for (source, mode, edits) in [
            ("a😀b", "unicode", vec![edit(1, 5, "猫")]),
            ("abcd", "deletion", vec![edit(1, 3, "")]),
            (
                "ab",
                "same-position-insertions",
                vec![edit(1, 1, "X"), edit(1, 1, "Y")],
            ),
            (
                "abcdef",
                "multiple",
                vec![edit(0, 1, "A"), edit(2, 4, "CD"), edit(6, 6, "!")],
            ),
        ] {
            let result = api.call_format(&mut store, &request(source, mode)).unwrap();
            assert_eq!(result, Ok(Update::Edits(edits)), "{mode}");
        }
    }
}

#[test]
fn preserves_absent_empty_and_unsorted_ranges_with_duplicates() {
    for (api, mut store) in guests() {
        let mut req = request("a😀b", "config");
        for (ranges, expected) in [
            (None, "a😀b"),
            (Some(vec![]), "ranges:empty"),
            (
                Some(vec![
                    ByteRange { start: 5, end: 6 },
                    ByteRange { start: 1, end: 5 },
                    ByteRange { start: 1, end: 5 },
                    ByteRange { start: 1, end: 1 },
                ]),
                "ranges:many:5-6,1-5,1-5,1-1",
            ),
        ] {
            req.ranges = ranges;
            let result = api.call_format(&mut store, &req).unwrap();
            assert_eq!(result, Ok(Update::Full(expected.into())));
        }
    }
}

#[test]
fn range_requests_preserve_the_optional_filename_and_original_offsets() {
    for (api, mut store) in guests() {
        let mut req = request("abcdef", "range-partial");
        req.ranges = Some(vec![ByteRange { start: 4, end: 6 }]);
        let result = api.call_format(&mut store, &req).unwrap();
        assert_eq!(result, Ok(Update::Edits(vec![edit(0, 1, "X")])));

        req.filename = None;
        let result = api.call_format(&mut store, &req).unwrap();
        assert_eq!(result, Ok(Update::Full("ranges:one:4-6".into())));
    }
}

#[test]
fn inline_and_registered_configs_decode_the_same_bytes() {
    for (api, mut store) in guests() {
        let mut req = request("a😀b", "config");
        let bytes = b"prefix:";
        let config = api
            .call_register_config(&mut store, bytes)
            .unwrap()
            .unwrap();
        for settings in [
            Settings::Inline(bytes.to_vec()),
            Settings::Registered(config),
        ] {
            req.config = Some(settings);
            let result = api.call_format(&mut store, &req).unwrap();
            assert_eq!(result, Ok(Update::Full("prefix:a😀b".into())));
        }
        config.resource_drop(&mut store).unwrap();

        req.config = Some(Settings::Inline(vec![0xff]));
        let inline = api.call_format(&mut store, &req).unwrap().unwrap_err();
        let registered = api
            .call_register_config(&mut store, &[0xff])
            .unwrap()
            .unwrap_err();
        for error in [inline, registered] {
            assert!(error.contains("config must be valid UTF-8"), "{error}");
        }
    }
}

#[test]
fn diagnostics_leave_the_instance_and_borrowed_config_usable() {
    for (api, mut store) in guests() {
        let mut req = request("a😀b", "config");
        let config = api
            .call_register_config(&mut store, "前:".as_bytes())
            .unwrap()
            .unwrap();
        req.config = Some(Settings::Registered(config));
        req.ranges = Some(vec![ByteRange { start: 2, end: 5 }]);
        let error = api.call_format(&mut store, &req).unwrap().unwrap_err();
        assert!(error.contains("UTF-8"), "{error}");
        req.ranges = None;
        for (mode, expected) in [
            ("invalid-unicode-boundary", "UTF-8"),
            ("error", "requested conformance error"),
        ] {
            req.filename = Some(mode.into());
            let error = api.call_format(&mut store, &req).unwrap().unwrap_err();
            assert!(error.contains(expected), "{error}");
        }
        req.filename = Some("config".into());
        assert_eq!(
            api.call_format(&mut store, &req).unwrap(),
            Ok(Update::Full("前:a😀b".into()))
        );
        config.resource_drop(&mut store).unwrap();
        assert!(api.call_format(&mut store, &req).is_err());
    }
}

#[test]
fn config_resources_are_local_to_an_instance_even_in_one_store() {
    for fixture in &FIXTURES {
        let component = fixture.component();
        let engine = component.engine();
        let mut store = Store::new(engine, ());
        let linker = Linker::new(engine);
        let first = Plugin::instantiate(&mut store, component, &linker).unwrap();
        let second = Plugin::instantiate(&mut store, component, &linker).unwrap();
        let owner = first.wasm_fmt_bridge_formatter();
        let other = second.wasm_fmt_bridge_formatter();
        let config = owner
            .call_register_config(&mut store, b"private:")
            .unwrap()
            .unwrap();
        let mut req = request("text", "config");
        req.config = Some(Settings::Registered(config));
        assert_eq!(
            owner.call_format(&mut store, &req).unwrap(),
            Ok(Update::Full("private:text".into()))
        );
        // An invalid borrow fails during lowering. Retire the store with its resources.
        assert!(other.call_format(&mut store, &req).is_err());
    }
}

#[test]
fn reclaims_transient_allocations_while_retaining_a_live_config() {
    for (api, mut store) in guests() {
        let config = api
            .call_register_config(&mut store, b"kept:")
            .unwrap()
            .unwrap();
        let mut req = request("a".repeat(65536), "insertion");
        req.config = Some(Settings::Registered(config));
        for _ in 0..256 {
            let result = api.call_format(&mut store, &req).unwrap();
            assert_eq!(result, Ok(Update::Edits(vec![edit(2, 2, "XY")])));
        }
        req.source = "body".into();
        req.filename = Some("config".into());
        assert_eq!(
            api.call_format(&mut store, &req).unwrap(),
            Ok(Update::Full("kept:body".into()))
        );
        config.resource_drop(&mut store).unwrap();
    }
}

#[test]
fn dropping_configs_reclaims_their_decoded_contents() {
    let bytes = vec![b'x'; 128 * 1024];
    for (api, mut store) in guests() {
        for _ in 0..160 {
            let config = api
                .call_register_config(&mut store, &bytes)
                .unwrap()
                .unwrap();
            config.resource_drop(&mut store).unwrap();
        }
    }
}
