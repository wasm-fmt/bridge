//! The shared formatter contract and its generated Rust guest bindings.

/// WIT source shared by guest generators and the component encoder.
pub const SOURCE: &str = include_str!("../bridge.wit");

#[cfg(feature = "guest")]
pub mod bindings {
    #[cfg(not(feature = "host-formatting"))]
    wit_bindgen::generate!({
        path: "bridge.wit",
        world: "plugin",
        pub_export_macro: true,
    });

    #[cfg(feature = "host-formatting")]
    wit_bindgen::generate!({
        path: "bridge.wit",
        world: "plugin-with-host",
        pub_export_macro: true,
    });
}
