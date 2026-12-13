// Package bridge exports TinyGo formatters through the shared wasm-fmt WIT.
// Bind one engine per instance with Export. Registered configurations belong
// to that engine and remain live until the host drops the resource.
package bridge
