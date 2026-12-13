use std::{
    path::Path,
    sync::{LazyLock, OnceLock},
};
use wasmtime::{Config, Engine, OptLevel, StoreLimits, StoreLimitsBuilder, component::Component};

pub struct Fixture {
    name: &'static str,
    compiled: OnceLock<Component>,
}

impl Fixture {
    pub const fn new(name: &'static str) -> Self {
        Self {
            name,
            compiled: OnceLock::new(),
        }
    }

    pub fn component(&self) -> &Component {
        // The test harness prints this context only on failure.
        eprintln!("testing {}.component.wasm", self.name);
        self.compiled.get_or_init(|| compile(self.name))
    }
}

fn compile(name: &str) -> Component {
    static ENGINE: LazyLock<Engine> =
        LazyLock::new(|| Engine::new(Config::new().cranelift_opt_level(OptLevel::None)).unwrap());
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../artifacts")
        .join(format!("{name}.component.wasm"));
    Component::from_file(&ENGINE, &path).unwrap_or_else(|error| {
        panic!(
            "failed to load {} (build with `npm run build --workspace conformance`): {error:#}",
            path.display()
        )
    })
}

// The stress tests transfer at least this many bytes through a single instance.
pub fn limits() -> StoreLimits {
    StoreLimitsBuilder::new()
        .memory_size(16 * 1024 * 1024)
        .trap_on_grow_failure(true)
        .build()
}
