//go:build tinygo.wasm && wasm_unknown

package bridge

import "unicode/utf8"

func exchange(req EmbeddedRequest) (EmbeddedResult, error) {
	// The host lowers its reply through cabi_realloc. It can be collected
	// after copying the string, independently of the original request.
	saved := live
	live = nil
	defer func() { live = saved }()
	return callFormatEmbedded(req)
}

func readText(ptr, size uint32) string {
	value := argument(ptr, size)
	if !utf8.Valid(value) {
		panic("invalid embedded UTF-8")
	}
	return string(value)
}
