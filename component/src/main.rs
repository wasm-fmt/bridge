mod tinygo;

use std::{env, fs, path::Path};

use anyhow::{Context, Result, bail, ensure};
use wasmparser::{Parser, Payload};
use wit_bindgen_core::{
    Files,
    wit_parser::{PackageId, Resolve, WorldId},
};
use wit_component::{ComponentEncoder, StringEncoding};

const USAGE: &str = "usage: wasm-fmt-component c-bindings DIR [--with-host]
       wasm-fmt-component tinygo-bindings DIR [--check]
       wasm-fmt-component build INPUT.wasm OUTPUT.wasm";

fn main() -> Result<()> {
    let mut args: Vec<_> = env::args().skip(1).collect();
    let host = args.last().is_some_and(|s| s == "--with-host");
    if host {
        args.pop();
    }
    let (mut resolve, package) = contract()?;
    match args.as_slice() {
        [cmd, dir] if cmd == "c-bindings" => {
            let world = select_world(&resolve, package, host)?;
            let mut files = Files::default();
            wit_bindgen_c::Opts::default()
                .build()
                .generate(&mut resolve, world, &mut files)?;
            fs::create_dir_all(dir)?;
            for (name, data) in files.iter() {
                fs::write(Path::new(dir).join(name), data)?;
            }
        }
        [cmd, dir, flags @ ..] if cmd == "tinygo-bindings" && !host => {
            let check = match flags {
                [] => false,
                [flag] if flag == "--check" => true,
                _ => bail!("{USAGE}"),
            };
            tinygo::write_bindings(&mut resolve, package, Path::new(dir), check)?;
        }
        [cmd, input, output] if cmd == "build" && !host => {
            let output = Path::new(output);
            ensure!(output.extension().is_some_and(|s| s == "wasm"), "{USAGE}");
            let raw = fs::read(input).with_context(|| format!("reading {input}"))?;
            let component = encode(&resolve, package, raw)?;
            let core = formatter_module(&resolve, package, &component)?;
            fs::write(output, core)?;
            fs::write(output.with_extension("component.wasm"), component)?;
        }
        _ => bail!("{USAGE}"),
    }
    Ok(())
}

fn contract() -> Result<(Resolve, PackageId)> {
    let mut resolve = Resolve::new();
    let package = resolve.push_str("bridge.wit", wasm_fmt_wit::SOURCE)?;
    Ok((resolve, package))
}

fn select_world(resolve: &Resolve, package: PackageId, host: bool) -> Result<WorldId> {
    let name = if host { "plugin-with-host" } else { "plugin" };
    resolve.select_world(&[package], Some(name))
}

fn encode(resolve: &Resolve, package: PackageId, mut module: Vec<u8>) -> Result<Vec<u8>> {
    ensure!(Parser::is_core_wasm(&module), "expected a core module");
    let host_interface = resolve.id_of_name(package, "host");
    let mut has_metadata = false;
    let mut host = false;
    for item in Parser::new(0).parse_all(&module) {
        match item? {
            Payload::ImportSection(imports) => {
                for import in imports.into_imports() {
                    host |= import?.module == host_interface;
                }
            }
            Payload::CustomSection(section) => {
                has_metadata |= section.name().starts_with("component-type");
            }
            _ => {}
        }
    }
    let world = select_world(resolve, package, host)?;
    if !has_metadata {
        wit_component::embed_component_metadata(
            &mut module,
            resolve,
            world,
            StringEncoding::UTF8,
            false,
        )?;
    }
    let component = ComponentEncoder::default()
        .module(&module)?
        .validate(true)
        .encode()?;
    wit_component::targets(resolve, world, &component, false)?;
    Ok(component)
}

// The encoder consumes WIT metadata and can add other helper modules. Deliver
// exactly the bytes it embedded for the formatter to JavaScript as well.
fn formatter_module<'a>(
    resolve: &Resolve,
    package: PackageId,
    component: &'a [u8],
) -> Result<&'a [u8]> {
    let format = format!("{}#format", resolve.id_of_name(package, "formatter"));
    let mut found = None;
    for item in Parser::new(0).parse_all(component) {
        let Payload::ModuleSection {
            unchecked_range, ..
        } = item?
        else {
            continue;
        };
        let start = usize::try_from(unchecked_range.start)?;
        let end = usize::try_from(unchecked_range.end)?;
        let module = component
            .get(start..end)
            .context("embedded module extends beyond the component")?;
        if exports_format(module, &format)? {
            ensure!(
                found.replace(module).is_none(),
                "multiple formatter modules"
            );
        }
    }
    found.context("missing wasm-fmt canonical format export")
}

fn exports_format(module: &[u8], format: &str) -> Result<bool> {
    for section in Parser::new(0).parse_all(module) {
        let Payload::ExportSection(exports) = section? else {
            continue;
        };
        for export in exports {
            if export?.name == format {
                return Ok(true);
            }
        }
    }
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use wit_bindgen_core::wit_parser::{LiftLowerAbi, ManglingAndAbi};

    #[test]
    fn both_worlds_keep_the_same_core() -> Result<()> {
        let (resolve, package) = contract()?;
        for host in [false, true] {
            let world = select_world(&resolve, package, host)?;
            let core = wit_component::dummy_module(
                &resolve,
                world,
                ManglingAndAbi::Legacy(LiftLowerAbi::Sync),
                wit_component::IndexType::I32,
            );
            let component = encode(&resolve, package, core.clone())?;
            // Producers metadata may be appended by ComponentEncoder.
            wit_component::targets(&resolve, world, &component, false)?;
            let embedded = formatter_module(&resolve, package, &component)?;
            assert!(embedded.starts_with(&core));
            assert_eq!(
                component
                    .windows(embedded.len())
                    .filter(|w| *w == embedded)
                    .count(),
                1
            );
            assert!(encode(&resolve, package, component).is_err());
        }
        Ok(())
    }

    #[test]
    fn reject_truncated_module_section() -> Result<()> {
        let (resolve, package) = contract()?;
        // The module section declares eight bytes but has no payload.
        let component = b"\0asm\x0d\0\x01\0\x01\x08";
        assert!(formatter_module(&resolve, package, component).is_err());
        Ok(())
    }

    #[test]
    fn reject_non_formatter() -> Result<()> {
        let (resolve, package) = contract()?;
        assert!(encode(&resolve, package, b"\0asm\x01\0\0\0".to_vec()).is_err());
        Ok(())
    }
}
