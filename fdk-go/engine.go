package bridge

import (
	"bytes"
	"errors"
	"fmt"
)

// TextRange is a half-open range of UTF-8 byte offsets in the original source.
type TextRange struct {
	Start uint32
	End   uint32
}

// TextEdit replaces Range in the original source with Text.
type TextEdit struct {
	Range TextRange
	Text  string
}

type formatResultKind uint8

const (
	resultUnchanged formatResultKind = iota
	resultFullUpdate
	resultPartialUpdate
	resultError
)

// FormatResult is the result returned by a formatter.
//
// Construct results with Unchanged, FullUpdate, PartialUpdate, FormatError, or
// FromBytes.
type FormatResult struct {
	kind   formatResultKind
	output []byte
	edits  []TextEdit
	err    error
}

// Unchanged reports that the original source should be returned as-is.
func Unchanged() FormatResult {
	return FormatResult{kind: resultUnchanged}
}

// FullUpdate reports a complete replacement for the source.
func FullUpdate(output []byte) FormatResult {
	return FormatResult{kind: resultFullUpdate, output: output}
}

// PartialUpdate reports ordered, non-overlapping edits against the original
// source. An empty edit list is a valid partial update.
func PartialUpdate(edits []TextEdit) FormatResult {
	return FormatResult{kind: resultPartialUpdate, edits: edits}
}

// FormatError reports a formatter error.
func FormatError(err error) FormatResult {
	if err == nil {
		err = errors.New("formatter returned a nil error")
	}
	return FormatResult{kind: resultError, err: err}
}

// FromBytes converts the conventional formatted-bytes-and-error result into a
// FormatResult. Successful output always produces a FullUpdate; callers must
// return Unchanged explicitly when that distinction matters.
func FromBytes(output []byte, err error) FormatResult {
	if err != nil {
		return FormatError(err)
	}
	return FullUpdate(output)
}

type Formatter interface {
	Format(source []byte, filename *string) FormatResult
}

// RangeFormatter supports both whole-file and range formatting. Ranges are
// half-open UTF-8 byte ranges in source. A nil slice means the request omitted
// ranges; a non-nil empty slice means it explicitly requested zero ranges.
type RangeFormatter interface {
	Format(source []byte, filename *string, ranges []TextRange) FormatResult
}

type ConfigFormatter[C any] interface {
	DecodeConfig(config []byte) (C, error)
	DefaultConfig() C
	Format(source []byte, filename *string, config C) FormatResult
}

// ConfigRangeFormatter supports configuration and range formatting.
type ConfigRangeFormatter[C any] interface {
	DecodeConfig(config []byte) (C, error)
	DefaultConfig() C
	Format(source []byte, filename *string, ranges []TextRange, config C) FormatResult
}

type engineFormatter[C any] interface {
	supportsConfig() bool
	supportsRanges() bool
	decodeConfig(config []byte) (C, error)
	defaultConfig() C
	format(source []byte, filename *string, ranges []TextRange, config C) FormatResult
}

// NoConfig is the engine state used by formatters without configuration support.
type NoConfig struct{}

type formatterAdapter struct {
	formatter Formatter
}

func (a formatterAdapter) supportsConfig() bool {
	return false
}

func (a formatterAdapter) supportsRanges() bool {
	return false
}

func (a formatterAdapter) decodeConfig([]byte) (NoConfig, error) {
	return NoConfig{}, errors.New("formatter does not support configuration")
}

func (a formatterAdapter) defaultConfig() NoConfig {
	return NoConfig{}
}

func (a formatterAdapter) format(
	source []byte,
	filename *string,
	_ []TextRange,
	_ NoConfig,
) FormatResult {
	return a.formatter.Format(source, filename)
}

type rangeFormatterAdapter struct {
	formatter RangeFormatter
}

func (a rangeFormatterAdapter) supportsConfig() bool {
	return false
}

func (a rangeFormatterAdapter) supportsRanges() bool {
	return true
}

func (a rangeFormatterAdapter) decodeConfig([]byte) (NoConfig, error) {
	return NoConfig{}, errors.New("formatter does not support configuration")
}

func (a rangeFormatterAdapter) defaultConfig() NoConfig {
	return NoConfig{}
}

func (a rangeFormatterAdapter) format(
	source []byte,
	filename *string,
	ranges []TextRange,
	_ NoConfig,
) FormatResult {
	return a.formatter.Format(source, filename, ranges)
}

type configFormatterAdapter[C any] struct {
	formatter ConfigFormatter[C]
}

func (a configFormatterAdapter[C]) supportsConfig() bool {
	return true
}

func (a configFormatterAdapter[C]) supportsRanges() bool {
	return false
}

func (a configFormatterAdapter[C]) decodeConfig(config []byte) (C, error) {
	return a.formatter.DecodeConfig(config)
}

func (a configFormatterAdapter[C]) defaultConfig() C {
	return a.formatter.DefaultConfig()
}

func (a configFormatterAdapter[C]) format(
	source []byte,
	filename *string,
	_ []TextRange,
	config C,
) FormatResult {
	return a.formatter.Format(source, filename, config)
}

type configRangeFormatterAdapter[C any] struct {
	formatter ConfigRangeFormatter[C]
}

func (a configRangeFormatterAdapter[C]) supportsConfig() bool {
	return true
}

func (a configRangeFormatterAdapter[C]) supportsRanges() bool {
	return true
}

func (a configRangeFormatterAdapter[C]) decodeConfig(config []byte) (C, error) {
	return a.formatter.DecodeConfig(config)
}

func (a configRangeFormatterAdapter[C]) defaultConfig() C {
	return a.formatter.DefaultConfig()
}

func (a configRangeFormatterAdapter[C]) format(
	source []byte,
	filename *string,
	ranges []TextRange,
	config C,
) FormatResult {
	return a.formatter.Format(source, filename, ranges, config)
}

type Engine[C any] struct {
	formatter        engineFormatter[C]
	registeredConfig map[uint32]C
}

func NewEngine(formatter Formatter) *Engine[NoConfig] {
	return &Engine[NoConfig]{
		formatter:        formatterAdapter{formatter: formatter},
		registeredConfig: make(map[uint32]NoConfig),
	}
}

func NewRangeEngine(formatter RangeFormatter) *Engine[NoConfig] {
	return &Engine[NoConfig]{
		formatter:        rangeFormatterAdapter{formatter: formatter},
		registeredConfig: make(map[uint32]NoConfig),
	}
}

func NewConfigEngine[C any](formatter ConfigFormatter[C]) *Engine[C] {
	return &Engine[C]{
		formatter:        configFormatterAdapter[C]{formatter: formatter},
		registeredConfig: make(map[uint32]C),
	}
}

func NewConfigRangeEngine[C any](formatter ConfigRangeFormatter[C]) *Engine[C] {
	return &Engine[C]{
		formatter:        configRangeFormatterAdapter[C]{formatter: formatter},
		registeredConfig: make(map[uint32]C),
	}
}

// RegisterConfigBytes eagerly decodes a configuration owned by one guest.
func (e *Engine[C]) RegisterConfigBytes(id uint32, input []byte) error {
	if !e.formatter.supportsConfig() {
		return errors.New("formatter does not support configuration")
	}
	if id == 0 {
		return errors.New("config id 0 is reserved")
	}
	if _, exists := e.registeredConfig[id]; exists {
		return fmt.Errorf("registered_config id %d is already live", id)
	}
	config, err := e.formatter.decodeConfig(bytes.Clone(input))
	if err != nil {
		return err
	}
	e.registeredConfig[id] = config
	return nil
}

func (e *Engine[C]) ReleaseConfig(id uint32) {
	delete(e.registeredConfig, id)
}
