use super::*;
use quote::quote;
use syn::parse_quote;

#[test]
fn config_attribute_rejects_generics() {
    let generic: Item = parse_quote! {
        struct GenericOptions<T>(T);
    };

    assert!(expand_config(generic).is_err());
}

#[test]
fn config_attribute_rejects_arguments_and_non_type_items() {
    let arguments = quote!(serde);
    let function = parse_quote! {
        fn options() {}
    };

    assert!(validate_config_attribute_arguments(&arguments).is_err());
    assert!(expand_config(function).is_err());
}

#[test]
fn rejects_unknown_parameter_names() {
    let function = parse_quote! {
        fn format(input: &str) -> Result<String, String> {
            Ok(input.to_string())
        }
    };

    assert!(expand_formatter(function).is_err());
}

#[test]
fn rejects_wrong_parameter_types() {
    let source = parse_quote! {
        fn format(source: String) -> Result<String, String> {
            Ok(source)
        }
    };
    let filename = parse_quote! {
        fn format(source: &str, filename: &str) -> Result<String, String> {
            Ok(format!("{filename}{source}"))
        }
    };
    let config = parse_quote! {
        fn format(source: &str, config: Options) -> Result<String, String> {
            todo!()
        }
    };
    let ranges = parse_quote! {
        fn format(source: &str, ranges: Vec<Range<u32>>) -> String {
            source.to_string()
        }
    };

    assert!(expand_formatter(source).is_err());
    assert!(expand_formatter(filename).is_err());
    assert!(expand_formatter(config).is_err());
    assert!(expand_formatter(ranges).is_err());
}

#[test]
fn rejects_functions_without_source() {
    let function = parse_quote! {
        fn format(config: &Options) -> Result<String, String> {
            todo!()
        }
    };

    assert!(expand_formatter(function).is_err());
}

#[test]
fn reports_attribute_arguments_as_unsupported() {
    let args = quote!(config = Options);
    assert!(validate_attribute_arguments(&args).is_err());
}

#[test]
fn accepts_formatter_endpoint_names() {
    for name in ["format", "format_range", "r#format"] {
        let function =
            syn::parse_str(&format!("fn {name}(source: &str) -> &str {{ source }}")).unwrap();
        assert!(expand_formatter(function).is_ok());
    }
}

#[test]
fn unsupported_endpoints_fail_during_attribute_expansion() {
    for name in ["custom", "register_config", "格式化"] {
        let function =
            syn::parse_str(&format!("fn {name}(source: &str) -> &str {{ source }}")).unwrap();
        let error = expand_formatter(function).unwrap_err();
        assert_eq!(
            error.to_string(),
            "the formatter world supports format and format_range"
        );
    }
}
