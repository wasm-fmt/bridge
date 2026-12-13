//! Attribute entry points and expansion into typed formatter endpoints.

mod signature;
#[cfg(test)]
mod tests;

use proc_macro::TokenStream;
use proc_macro2::TokenStream as TokenStream2;
use quote::{format_ident, quote};
use syn::{Error, Item, ItemFn, Result, ext::IdentExt, parse_macro_input};

use signature::{ConfigMode, FormatterParameter, FormatterSignature, RangesMode};

/// Declares a custom struct or enum as the guest's one formatter configuration type.
///
/// This attribute never implements `bridge::Config` or chooses an encoding.
/// The annotated type must provide that implementation explicitly. It also
/// marks the concrete type stored in a configuration resource.
#[proc_macro_attribute]
pub fn config(args: TokenStream, input: TokenStream) -> TokenStream {
    let args = TokenStream2::from(args);
    if let Err(error) = validate_config_attribute_arguments(&args) {
        return error.into_compile_error().into();
    }

    let item = parse_macro_input!(input as Item);

    expand_config(item)
        .unwrap_or_else(Error::into_compile_error)
        .into()
}

/// Declares a typed formatter endpoint for the shared WIT interface.
///
/// Parameters may appear in any order. Their conventional names determine
/// their Bridge request fields:
///
/// - `host: &bridge::Host<'_>` for synchronous embedded formatting
/// - `source: &str`
/// - `filename: Option<&str>`
/// - `config: &T` where an absent field supplies `T::default()`
/// - `config: Option<&T>` to preserve absent versus present config
/// - `ranges: &[Range<u32>]` for a required ranges field
/// - `ranges: Option<&[Range<u32>]>` for an optional ranges field
///
/// The return value must implement `bridge::IntoFormatResult`.
///
/// A Wasm guest exports `format`. If the same module declares `format_range`,
/// requests with a ranges field (including an empty list) use that function.
#[proc_macro_attribute]
pub fn formatter(args: TokenStream, input: TokenStream) -> TokenStream {
    let args = TokenStream2::from(args);
    if let Err(error) = validate_attribute_arguments(&args) {
        return error.into_compile_error().into();
    }

    let function = parse_macro_input!(input as ItemFn);

    expand_formatter(function)
        .unwrap_or_else(Error::into_compile_error)
        .into()
}

fn expand_config(item: Item) -> Result<TokenStream2> {
    let (name, generics) = match &item {
        Item::Struct(item) => (&item.ident, &item.generics),
        Item::Enum(item) => (&item.ident, &item.generics),
        _ => {
            return Err(Error::new_spanned(
                item,
                "`#[bridge::config]` may only annotate a struct or enum",
            ));
        }
    };
    if !generics.params.is_empty() || generics.where_clause.is_some() {
        return Err(Error::new_spanned(
            generics,
            "`#[bridge::config]` requires a concrete, non-generic guest config type",
        ));
    }

    Ok(quote! {
        #item
        ::bridge::__bridge_config!(#name);
    })
}

fn validate_config_attribute_arguments(args: &TokenStream2) -> Result<()> {
    if args.is_empty() {
        return Ok(());
    }

    Err(Error::new_spanned(
        args,
        "`#[bridge::config]` does not accept arguments",
    ))
}

fn expand_formatter(function: ItemFn) -> Result<TokenStream2> {
    let signature = FormatterSignature::from_function(&function)?;
    let function_name = &function.sig.ident;
    let endpoint_name = function_name.unraw();
    let endpoint_function = format_ident!("__bridge_endpoint_{}", endpoint_name);
    let endpoint = format_ident!("__BridgeEndpoint_{}", endpoint_name);
    let config_mode = signature.config_mode;
    let config_type = signature
        .config_type
        .map(|config_type| quote!(#config_type))
        .unwrap_or_else(|| quote!(::bridge::NoConfig));
    let call_arguments = signature
        .parameters
        .iter()
        .map(FormatterParameter::expression);
    let ranges_mode = signature.ranges_mode.expression();
    let host = signature
        .parameters
        .contains(&FormatterParameter::Host)
        .then(|| {
            quote! {
                // This wrapper runs only after FDK request/config decoding.
                let _bridge_host = unsafe { ::bridge::Host::__for_call(_bridge_source) };
            }
        });
    let config_mode = match config_mode {
        ConfigMode::Default => quote!(::bridge::ConfigMode::Default(
            ::std::default::Default::default
        )),
        ConfigMode::Optional => quote!(::bridge::ConfigMode::Optional),
        ConfigMode::Unsupported => quote!(::bridge::ConfigMode::Unsupported),
    };

    Ok(quote! {
        #function

        #[doc(hidden)]
        fn #endpoint_function(
            _bridge_source: &str,
            _bridge_filename: Option<&str>,
            _bridge_config: Option<&#config_type>,
            _bridge_ranges: Option<&[::std::ops::Range<u32>]>,
        ) -> ::bridge::FormatResult {
            #host
            ::bridge::IntoFormatResult::into_format_result(
                #function_name(#(#call_arguments),*)
            )
        }

        #[doc(hidden)]
        #[allow(non_camel_case_types)]
        enum #endpoint {}

        impl ::bridge::__private::Endpoint for #endpoint {
            type Config = #config_type;
            const CONFIG: ::bridge::ConfigMode<Self::Config> = #config_mode;
            const RANGES: ::bridge::RangesMode = #ranges_mode;
            const FORMAT: ::bridge::__private::FormatFn<Self::Config> = #endpoint_function;
        }

        ::bridge::__bridge_export!(#endpoint_name, #endpoint);
    })
}

fn validate_attribute_arguments(args: &TokenStream2) -> Result<()> {
    if args.is_empty() {
        return Ok(());
    }

    Err(Error::new_spanned(
        args,
        "`#[bridge::formatter]` does not accept arguments; declare a parameter named `config` instead",
    ))
}

impl FormatterParameter {
    fn expression(&self) -> TokenStream2 {
        match self {
            Self::Host => quote!(&_bridge_host),
            Self::Source => quote!(_bridge_source),
            Self::Filename => quote!(_bridge_filename),
            Self::ConfigDefault => {
                quote!(_bridge_config.expect("Bridge resolved the default config"))
            }
            Self::ConfigOptional => quote!(_bridge_config),
            Self::RangesRequired => {
                quote!(_bridge_ranges.expect("Bridge validated the required ranges field"))
            }
            Self::RangesOptional => quote!(_bridge_ranges),
        }
    }
}

impl RangesMode {
    fn expression(self) -> TokenStream2 {
        match self {
            Self::Unsupported => quote!(::bridge::RangesMode::Unsupported),
            Self::Optional => quote!(::bridge::RangesMode::Optional),
            Self::Required => quote!(::bridge::RangesMode::Required),
        }
    }
}
