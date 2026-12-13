#[cfg(feature = "host-formatting")]
mod embedded;
#[cfg(not(feature = "host-formatting"))]
mod fixture;
