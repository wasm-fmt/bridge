mod common;

use common::Fixture;
use wasmtime::{
    Store, StoreLimits, Trap,
    component::{HasSelf, Linker},
};

wasmtime::component::bindgen!({
    path: "../../../wit",
    world: "plugin-with-host",
    additional_derives: [PartialEq],
});

use exports::wasm_fmt::bridge::formatter::{Guest, Request, Settings, Update};

static RUST: Fixture = Fixture::new("rust-host");
static TINYGO: Fixture = Fixture::new("go-host");

type Reply = Result<Option<String>, String>;

struct Host {
    limits: StoreLimits,
    callback: Box<dyn FnMut(String) -> Reply + Send>,
}

impl wasm_fmt::bridge::host::Host for Host {
    fn format_embedded(
        &mut self,
        source: String,
        filename: String,
        line_width: Option<u32>,
    ) -> Reply {
        assert_eq!(filename, "embedded.py");
        assert_eq!(line_width, Some(60));
        (self.callback)(source)
    }
}

struct Instance {
    store: Store<Host>,
    api: Guest,
}

impl Instance {
    fn new(fixture: &Fixture, callback: impl FnMut(String) -> Reply + Send + 'static) -> Self {
        let component = fixture.component();
        let engine = component.engine();
        let mut linker = Linker::new(engine);
        PluginWithHost::add_to_linker::<_, HasSelf<Host>>(&mut linker, |host| host).unwrap();
        let host = Host {
            limits: common::limits(),
            callback: Box::new(callback),
        };
        let mut store = Store::new(engine, host);
        store.limiter(|host| &mut host.limits);
        let plugin = PluginWithHost::instantiate(&mut store, component, &linker).unwrap();
        Self {
            store,
            api: plugin.wasm_fmt_bridge_formatter().clone(),
        }
    }

    fn embedded(&mut self, source: &str) -> wasmtime::Result<Result<Update, String>> {
        let req = Request {
            source: source.into(),
            filename: Some("embedded".into()),
            config: None,
            ranges: None,
        };
        self.api.call_format(&mut self.store, &req)
    }
}

#[test]
fn requires_the_host_import() {
    for fixture in [&RUST, &TINYGO] {
        let component = fixture.component();
        let empty = Linker::<()>::new(component.engine());
        assert!(empty.instantiate_pre(component).is_err());
    }
}

#[test]
fn preserves_skip_empty_and_unicode_replies_and_recovers_from_diagnostics() {
    for fixture in [&RUST, &TINYGO] {
        let mut guest = Instance::new(fixture, |source| match source.as_str() {
            "skip" => Ok(None),
            "empty" => Ok(Some(String::new())),
            "error" => Err("child error".into()),
            "猫😀" => Ok(Some(format!("\u{feff}{source}"))),
            _ => panic!("unexpected source {source:?}"),
        });
        assert_eq!(guest.embedded("skip").unwrap(), Ok(Update::Unchanged));
        assert_eq!(
            guest.embedded("empty").unwrap(),
            Ok(Update::Full(String::new()))
        );
        assert_eq!(guest.embedded("error").unwrap(), Err("child error".into()));
        assert_eq!(
            guest.embedded("猫😀").unwrap(),
            Ok(Update::Full("\u{feff}猫😀".into()))
        );
    }
}

#[test]
fn distinguishes_missing_config_from_present_empty_bytes() {
    let mut guest = Instance::new(&RUST, |_| panic!("unexpected callback"));
    let config = guest
        .api
        .call_register_config(&mut guest.store, &[])
        .unwrap()
        .unwrap();
    for (settings, expected) in [
        (None, "false"),
        (Some(Settings::Inline(vec![])), "true"),
        (Some(Settings::Registered(config)), "true"),
    ] {
        let req = Request {
            source: "x".into(),
            filename: Some("has-config".into()),
            config: settings,
            ranges: None,
        };
        let result = guest.api.call_format(&mut guest.store, &req).unwrap();
        assert_eq!(result, Ok(Update::Full(expected.into())));
    }
    config.resource_drop(&mut guest.store).unwrap();
}

#[test]
fn reclaims_large_callback_results() {
    let expected = "猫".repeat(100_000);
    for fixture in [&RUST, &TINYGO] {
        let mut guest = Instance::new(fixture, |_| Ok(Some("猫".repeat(100_000))));
        for _ in 0..100 {
            let result = guest.embedded("x").unwrap();
            assert!(matches!(result, Ok(Update::Full(text)) if text == expected));
        }
    }
}

#[test]
fn a_child_trap_retires_only_the_child_store() {
    for (parent, child) in [(&RUST, &TINYGO), (&TINYGO, &RUST)] {
        let mut child = Some(Instance::new(child, |text| Ok(Some(text.to_uppercase()))));
        let mut parent = Instance::new(parent, move |source| {
            let Some(instance) = &mut child else {
                return Ok(None);
            };
            let input = if source == "fail" { "__trap" } else { &source };
            match instance.embedded(input) {
                Ok(Ok(Update::Full(text))) => Ok(Some(text)),
                Ok(other) => panic!("unexpected child result {other:?}"),
                Err(error) => {
                    assert!(error.is::<Trap>(), "{error:#}");
                    child = None;
                    Err("child trapped".into())
                }
            }
        });
        assert_eq!(
            parent.embedded("hello").unwrap(),
            Ok(Update::Full("HELLO".into()))
        );
        assert_eq!(
            parent.embedded("fail").unwrap(),
            Err("child trapped".into())
        );
        assert_eq!(parent.embedded("again").unwrap(), Ok(Update::Unchanged));
    }
}
