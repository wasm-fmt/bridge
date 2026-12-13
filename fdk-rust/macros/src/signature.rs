//! Validate attributes against the two endpoints of the formatter world.

mod types;

use syn::{Error, FnArg, ItemFn, Pat, Result, Type, ext::IdentExt};
use types::{
    immutable_reference_target, is_host_reference, is_optional_range_slice_reference,
    is_optional_str_reference, is_range_slice_reference, is_str_reference,
    optional_immutable_reference_target,
};

fn validate_function(function: &ItemFn) -> Result<()> {
    let signature = &function.sig;
    let endpoint_name = signature.ident.unraw().to_string();

    if !matches!(endpoint_name.as_str(), "format" | "format_range") {
        return Err(Error::new_spanned(
            &signature.ident,
            "the formatter world supports format and format_range",
        ));
    }

    if signature.constness.is_some() {
        return Err(Error::new_spanned(
            signature,
            "formatter functions cannot be const",
        ));
    }
    if signature.asyncness.is_some() {
        return Err(Error::new_spanned(
            signature,
            "formatter functions cannot be async",
        ));
    }
    if matches!(&signature.safety, syn::Safety::Unsafe(_)) {
        return Err(Error::new_spanned(
            signature,
            "formatter functions cannot be unsafe",
        ));
    }
    if signature.abi.is_some() {
        return Err(Error::new_spanned(
            signature,
            "formatter functions cannot declare an extern ABI",
        ));
    }
    if signature.variadic.is_some() {
        return Err(Error::new_spanned(
            signature,
            "formatter functions cannot be variadic",
        ));
    }
    if !signature.generics.params.is_empty() || signature.generics.where_clause.is_some() {
        return Err(Error::new_spanned(
            &signature.generics,
            "formatter functions cannot be generic",
        ));
    }

    Ok(())
}

pub(super) struct FormatterSignature {
    pub(super) config_type: Option<Type>,
    pub(super) config_mode: ConfigMode,
    pub(super) ranges_mode: RangesMode,
    pub(super) parameters: Vec<FormatterParameter>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum FormatterParameter {
    Host,
    Source,
    Filename,
    ConfigDefault,
    ConfigOptional,
    RangesRequired,
    RangesOptional,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum ConfigMode {
    Unsupported,
    Default,
    Optional,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum RangesMode {
    Unsupported,
    Optional,
    Required,
}

impl FormatterSignature {
    pub(super) fn from_function(function: &ItemFn) -> Result<Self> {
        validate_function(function)?;

        let mut has_source = false;
        let mut config_type = None;
        let mut config_mode = ConfigMode::Unsupported;
        let mut ranges_mode = RangesMode::Unsupported;
        let mut parameters = Vec::with_capacity(function.sig.inputs.len());

        for argument in &function.sig.inputs {
            let FnArg::Typed(argument) = argument else {
                return Err(Error::new_spanned(
                    argument,
                    "formatter must be a free function",
                ));
            };
            let Pat::Ident(pattern) = argument.pat.as_ref() else {
                return Err(Error::new_spanned(
                    &argument.pat,
                    "formatter parameters must use the names `source`, `filename`, `config`, `ranges`, or `host`",
                ));
            };
            if pattern.by_ref.is_some() || pattern.mutability.is_some() || pattern.subpat.is_some()
            {
                return Err(Error::new_spanned(
                    &argument.pat,
                    "formatter parameters must be plain identifiers",
                ));
            }

            match pattern.ident.unraw().to_string().as_str() {
                "host" => {
                    require_type(
                        argument.ty.as_ref(),
                        is_host_reference,
                        "`host` must have type `&bridge::Host<'_>`",
                    )?;
                    parameters.push(FormatterParameter::Host);
                }
                "source" => {
                    require_type(
                        argument.ty.as_ref(),
                        is_str_reference,
                        "`source` must have type `&str`",
                    )?;
                    has_source = true;
                    parameters.push(FormatterParameter::Source);
                }
                "filename" => {
                    require_type(
                        argument.ty.as_ref(),
                        is_optional_str_reference,
                        "`filename` must have type `Option<&str>`",
                    )?;
                    parameters.push(FormatterParameter::Filename);
                }
                "config" => {
                    if let Some(inner_type) = immutable_reference_target(argument.ty.as_ref()) {
                        config_type = Some(inner_type.clone());
                        config_mode = ConfigMode::Default;
                        parameters.push(FormatterParameter::ConfigDefault);
                    } else if let Some(inner_type) =
                        optional_immutable_reference_target(argument.ty.as_ref())
                    {
                        config_type = Some(inner_type.clone());
                        config_mode = ConfigMode::Optional;
                        parameters.push(FormatterParameter::ConfigOptional);
                    } else {
                        return Err(Error::new_spanned(
                            &argument.ty,
                            "`config` must have type `&T` or `Option<&T>` where `T: bridge::Config`",
                        ));
                    }
                }
                "ranges" => {
                    if is_range_slice_reference(argument.ty.as_ref()) {
                        ranges_mode = RangesMode::Required;
                        parameters.push(FormatterParameter::RangesRequired);
                    } else if is_optional_range_slice_reference(argument.ty.as_ref()) {
                        ranges_mode = RangesMode::Optional;
                        parameters.push(FormatterParameter::RangesOptional);
                    } else {
                        return Err(Error::new_spanned(
                            &argument.ty,
                            "`ranges` must have type `&[Range<u32>]` or `Option<&[Range<u32>]>`",
                        ));
                    }
                }
                _ => {
                    return Err(Error::new_spanned(
                        &pattern.ident,
                        "unknown formatter parameter; expected `source`, `filename`, `config`, `ranges`, or `host`",
                    ));
                }
            }
        }

        if !has_source {
            return Err(Error::new_spanned(
                &function.sig.ident,
                "formatter function must have a `source: &str` parameter",
            ));
        }

        Ok(Self {
            config_type,
            config_mode,
            ranges_mode,
            parameters,
        })
    }
}

fn require_type(actual: &Type, predicate: impl FnOnce(&Type) -> bool, message: &str) -> Result<()> {
    if predicate(actual) {
        return Ok(());
    }

    Err(Error::new_spanned(actual, message))
}
