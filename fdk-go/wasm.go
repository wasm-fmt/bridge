//go:build tinygo.wasm && wasm_unknown

package bridge

import (
	"errors"
	"strings"
	"unsafe"
)

// The canonical ABI lowers each string and list separately. Keep the Go
// allocations rooted until post-return, including the buffers of every edit.
// Pointers supplied by the caller must refer to allocations in this call.
var live [][]byte
var pending *uint32
var nextConfig uint32

type settings struct {
	inline     []byte
	registered *uint32
}

// Use aligned storage for results and let generated loads and stores operate
// on byte offsets, just as they do for list elements.
func returnArea(words []uint32) []byte {
	return unsafe.Slice((*byte)(unsafe.Pointer(unsafe.SliceData(words))), len(words)*4)
}

func address(bytes []byte) uint32 {
	return uint32(uintptr(unsafe.Pointer(unsafe.SliceData(bytes))))
}

func hold(bytes []byte) uint32 {
	if len(bytes) == 0 {
		return 4
	}
	live = append(live, bytes)
	return address(bytes)
}

func argument(ptr, length uint32) []byte {
	if length == 0 {
		return []byte{}
	}
	for _, bytes := range live {
		if address(bytes) == ptr && uint32(len(bytes)) == length {
			return bytes
		}
	}
	panic("invalid canonical argument allocation")
}

func listArgument(ptr, count, stride uint32) []byte {
	if count > ^uint32(0)/stride {
		panic("invalid canonical list count")
	}
	return argument(ptr, count*stride)
}

func realloc(ptr, previous, align, size uint32) uint32 {
	if align != 1 && align != 2 && align != 4 {
		panic("unsupported canonical alignment")
	}
	if size == 0 {
		return align
	}
	data := make([]byte, size)
	if previous != 0 {
		copy(data, argument(ptr, previous))
	}
	return hold(data)
}

// Each export has a distinct static return area. Its address identifies
// both the outstanding call and the matching post-return function.
func begin(out *uint32) {
	if pending != nil || engine == nil {
		panic("invalid formatter call")
	}
	pending = out
}

func finish(out *uint32, ptr uint32) {
	if pending != out || ptr != uint32(uintptr(unsafe.Pointer(out))) {
		panic("invalid post-return")
	}
	live = nil
	pending = nil
}

func diagnostic(err error) string {
	return strings.ToValidUTF8(err.Error(), "\uFFFD")
}

func registerConfig(bytes []byte) (uint32, error) {
	if nextConfig == ^uint32(0) {
		return 0, errors.New("configuration IDs exhausted")
	}
	id := nextConfig + 1
	if err := engine.RegisterConfigBytes(id, bytes); err != nil {
		return 0, err
	}
	nextConfig = id
	return id, nil
}
