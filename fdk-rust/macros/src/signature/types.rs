use syn::{GenericArgument, PathArguments, Type};

pub(super) fn is_host_reference(ty: &Type) -> bool {
    let Some(Type::Path(path)) = immutable_reference_target(ty) else {
        return false;
    };
    path.qself.is_none()
        && path
            .path
            .segments
            .last()
            .is_some_and(|part| part.ident == "Host")
}

pub(super) fn is_str_reference(ty: &Type) -> bool {
    let Some(inner_type) = immutable_reference_target(ty) else {
        return false;
    };

    is_str(inner_type)
}

pub(super) fn is_optional_str_reference(ty: &Type) -> bool {
    let Some(inner_type) = option_target(ty) else {
        return false;
    };

    is_str_reference(inner_type)
}

pub(super) fn is_range_slice_reference(ty: &Type) -> bool {
    let Some(inner_type) = immutable_reference_target(ty) else {
        return false;
    };
    let Type::Slice(slice) = strip_type_wrappers(inner_type) else {
        return false;
    };

    is_range_u32(slice.elem.as_ref())
}

pub(super) fn is_optional_range_slice_reference(ty: &Type) -> bool {
    let Some(inner_type) = option_target(ty) else {
        return false;
    };

    is_range_slice_reference(inner_type)
}

pub(super) fn optional_immutable_reference_target(ty: &Type) -> Option<&Type> {
    let inner_type = option_target(ty)?;
    immutable_reference_target(inner_type)
}

fn option_target(ty: &Type) -> Option<&Type> {
    let Type::Path(type_path) = strip_type_wrappers(ty) else {
        return None;
    };
    if type_path.qself.is_some() || !is_option_path(&type_path.path) {
        return None;
    }
    let segment = type_path.path.segments.last()?;
    let PathArguments::AngleBracketed(arguments) = &segment.arguments else {
        return None;
    };
    let mut arguments = arguments.args.iter();
    let GenericArgument::Type(inner_type) = arguments.next()? else {
        return None;
    };
    if arguments.next().is_some() {
        return None;
    }

    Some(strip_type_wrappers(inner_type))
}

fn is_range_u32(ty: &Type) -> bool {
    let Type::Path(type_path) = strip_type_wrappers(ty) else {
        return false;
    };
    if type_path.qself.is_some() || !is_range_path(&type_path.path) {
        return false;
    }
    let Some(segment) = type_path.path.segments.last() else {
        return false;
    };
    let PathArguments::AngleBracketed(arguments) = &segment.arguments else {
        return false;
    };
    let mut arguments = arguments.args.iter();
    let Some(GenericArgument::Type(inner_type)) = arguments.next() else {
        return false;
    };

    arguments.next().is_none() && is_u32(inner_type)
}

fn is_option_path(path: &syn::Path) -> bool {
    if path.segments.len() == 1 {
        return path
            .segments
            .first()
            .is_some_and(|segment| segment.ident == "Option");
    }
    if path.segments.len() != 3 {
        return false;
    }

    let mut segments = path.segments.iter();
    let root = segments.next().map(|segment| segment.ident.to_string());
    let module = segments.next().map(|segment| segment.ident.to_string());
    let name = segments.next().map(|segment| segment.ident.to_string());

    matches!(root.as_deref(), Some("std" | "core"))
        && module.as_deref() == Some("option")
        && name.as_deref() == Some("Option")
}

fn is_range_path(path: &syn::Path) -> bool {
    if path.segments.len() == 1 {
        return path
            .segments
            .first()
            .is_some_and(|segment| segment.ident == "Range");
    }
    if path.segments.len() != 3 {
        return false;
    }

    let mut segments = path.segments.iter();
    let root = segments.next().map(|segment| segment.ident.to_string());
    let module = segments.next().map(|segment| segment.ident.to_string());
    let name = segments.next().map(|segment| segment.ident.to_string());

    matches!(root.as_deref(), Some("std" | "core"))
        && module.as_deref() == Some("ops")
        && name.as_deref() == Some("Range")
}

pub(super) fn immutable_reference_target(ty: &Type) -> Option<&Type> {
    let Type::Reference(reference) = strip_type_wrappers(ty) else {
        return None;
    };
    if reference.mutability.is_some() {
        return None;
    }

    Some(strip_type_wrappers(reference.elem.as_ref()))
}

fn is_str(ty: &Type) -> bool {
    let Type::Path(type_path) = strip_type_wrappers(ty) else {
        return false;
    };

    type_path.qself.is_none() && type_path.path.is_ident("str")
}

fn is_u32(ty: &Type) -> bool {
    let Type::Path(type_path) = strip_type_wrappers(ty) else {
        return false;
    };

    type_path.qself.is_none() && type_path.path.is_ident("u32")
}

fn strip_type_wrappers(mut ty: &Type) -> &Type {
    loop {
        match ty {
            Type::Group(group) => ty = group.elem.as_ref(),
            Type::Paren(paren) => ty = paren.elem.as_ref(),
            _ => return ty,
        }
    }
}
