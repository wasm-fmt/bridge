package bridge

import (
	"errors"
	"unicode/utf8"
)

// EmbeddedRequest describes source under a virtual filename. LineWidth zero
// means no width hint; a positive value is mapped to target options by the host.
type EmbeddedRequest struct {
	Source    string
	Filename  string
	LineWidth uint32
}

// EmbeddedResult distinguishes an empty replacement from no replacement.
type EmbeddedResult struct {
	Text    string
	Handled bool
}

// Host is valid only during the formatter call that receives it. Its zero value
// and any retained handle are unusable. Calls must remain synchronous.
type Host struct{ call *hostCall }

type hostCall struct {
	active bool
}

func (h *Host) FormatEmbedded(request EmbeddedRequest) (EmbeddedResult, error) {
	if h == nil || h.call == nil || !h.call.active {
		return EmbeddedResult{}, errors.New("embedded host is outside its formatter call")
	}
	if request.Filename == "" || !utf8.ValidString(request.Filename) || !utf8.ValidString(request.Source) {
		return EmbeddedResult{}, errors.New("embedded request requires UTF-8 source and nonempty filename")
	}
	return exchange(request)
}

// HostFormatter supports config and optional ranges, with call-scoped host access.
// A formatter not supporting ranges must explicitly reject a non-nil ranges slice.
type HostFormatter[C any] interface {
	DecodeConfig([]byte) (C, error)
	DefaultConfig() C
	Format(source []byte, filename *string, ranges []TextRange, config C, host *Host) FormatResult
}

type hostFormatterAdapter[C any] struct {
	formatter HostFormatter[C]
}

func (a hostFormatterAdapter[C]) supportsConfig() bool { return true }
func (a hostFormatterAdapter[C]) supportsRanges() bool { return true }
func (a hostFormatterAdapter[C]) decodeConfig(bytes []byte) (C, error) {
	return a.formatter.DecodeConfig(bytes)
}
func (a hostFormatterAdapter[C]) defaultConfig() C { return a.formatter.DefaultConfig() }
func (a hostFormatterAdapter[C]) format(source []byte, filename *string, ranges []TextRange, config C) FormatResult {
	call := &hostCall{active: true}
	host := &Host{call: call}
	defer func() { call.active = false }()
	return a.formatter.Format(source, filename, ranges, config, host)
}

func NewHostEngine[C any](formatter HostFormatter[C]) *Engine[C] {
	return &Engine[C]{formatter: hostFormatterAdapter[C]{formatter}, registeredConfig: make(map[uint32]C)}
}
