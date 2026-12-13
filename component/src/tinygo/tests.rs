use super::*;
use crate::contract;

#[test]
fn symbols_follow_the_wit_package() -> Result<()> {
    let (mut resolve, package) = contract()?;
    resolve.packages[package].name.version = Some("7.2.3".parse().unwrap());
    let go = generate(&mut resolve, package)?;
    for name in [
        "[export]wasm-fmt:bridge/formatter@7.2.3 [resource-new]config",
        "wasm-fmt:bridge/formatter@7.2.3#[dtor]config",
        "wasm-fmt:bridge/formatter@7.2.3#format",
        "cabi_post_wasm-fmt:bridge/formatter@7.2.3#register-config",
        "wasm-fmt:bridge/host@7.2.3 format-embedded",
    ] {
        assert!(go.contains(name), "missing {name}");
    }
    Ok(())
}

#[test]
fn reordered_records_change_flat_parameters_and_list_offsets() -> Result<()> {
    let (mut resolve, package) = contract()?;
    for (_, ty) in resolve.types.iter_mut() {
        if let TypeDefKind::Record(record) = &mut ty.kind {
            record.fields.reverse();
        }
    }
    let go = generate(&mut resolve, package)?;
    assert!(go.contains("Source: argument(a10, a11)"));
    assert!(go.contains("End: binary.LittleEndian.Uint32(entry[0:])"));
    assert!(go.contains("Start: binary.LittleEndian.Uint32(entry[4:])"));
    assert!(go.contains("PutUint32(entry[0:], hold([]byte(item.Text)))"));
    assert!(go.contains("PutUint32(entry[8:], item.Range.End)"));
    assert!(go.contains("PutUint32(entry[12:], item.Range.Start)"));
    Ok(())
}

#[test]
fn reordered_cases_change_both_lifted_and_lowered_tags() -> Result<()> {
    let (mut resolve, package) = contract()?;
    for (_, ty) in resolve.types.iter_mut() {
        if let TypeDefKind::Variant(variant) = &mut ty.kind {
            variant.cases.reverse();
        }
    }
    let go = generate(&mut resolve, package)?;
    assert!(go.contains("case 0:\nvalue.registered = &a7"));
    assert!(go.contains("case 1:\nvalue.inline = argument(a7, a8)"));
    assert!(go.contains("payload := payload.Edits\nout[4] = 0"));
    assert!(go.contains("default:\nout[4] = 2"));
    Ok(())
}

#[test]
fn unknown_fdk_fields_are_reported_during_generation() -> Result<()> {
    let (mut resolve, package) = contract()?;
    let formatter = resolve.packages[package].interfaces["formatter"];
    let request = resolve.interfaces[formatter].types["request"];
    let TypeDefKind::Record(record) = &mut resolve.types[request].kind else {
        panic!("expected a request record");
    };
    record.fields[0].name = "new-field".into();
    let error = generate(&mut resolve, package).unwrap_err();
    assert!(format!("{error:#}").contains("unsupported field request.new-field"));
    Ok(())
}
