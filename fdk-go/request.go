package bridge

import (
	"bytes"
	"errors"
	"fmt"
	"unicode/utf8"
)

const maxUint32 = uint64(^uint32(0))

// Request contains guest arguments after transport decoding. Nil slices
// distinguish absent ranges and inline configuration from present empty lists.
type Request struct {
	Source           []byte
	Filename         *string
	Ranges           []TextRange
	InlineConfig     []byte
	RegisteredConfig *uint32
}

// Update is a validated formatter result. Exactly one non-nil slice selects
// a full or partial update. Both nil means unchanged.
type Update struct {
	Full  []byte
	Edits []TextEdit
}

// FormatRequest validates the WIT request before invoking the formatter.
func (e *Engine[C]) FormatRequest(req Request) (Update, error) {
	if !utf8.Valid(req.Source) {
		return Update{}, errors.New("source must be valid UTF-8")
	}
	if req.Filename != nil && !utf8.ValidString(*req.Filename) {
		return Update{}, errors.New("filename must be valid UTF-8")
	}
	if req.Ranges != nil && !e.formatter.supportsRanges() {
		return Update{}, errors.New("formatter does not support range formatting")
	}
	if err := validateRanges(req.Source, req.Ranges); err != nil {
		return Update{}, err
	}
	config, err := e.resolveConfig(req.InlineConfig, req.RegisteredConfig)
	if err != nil {
		return Update{}, err
	}

	// A formatter may mutate its input. Validate edits against the original.
	result := e.formatter.format(bytes.Clone(req.Source), req.Filename, req.Ranges, config)
	return validateUpdate(req.Source, result)
}

func (e *Engine[C]) resolveConfig(inline []byte, registered *uint32) (C, error) {
	var zero C
	if inline == nil && registered == nil {
		return e.formatter.defaultConfig(), nil
	}
	if inline != nil && registered != nil {
		return zero, errors.New("inline and registered configurations are mutually exclusive")
	}
	if !e.formatter.supportsConfig() {
		return zero, errors.New("formatter does not support configuration")
	}
	if registered == nil {
		return e.formatter.decodeConfig(bytes.Clone(inline))
	}
	config, ok := e.registeredConfig[*registered]
	if !ok {
		return zero, fmt.Errorf("configuration %d was not found", *registered)
	}
	return config, nil
}

func validateUpdate(source []byte, result FormatResult) (Update, error) {
	switch result.kind {
	case resultUnchanged:
		return Update{}, nil
	case resultFullUpdate:
		if !utf8.Valid(result.output) {
			return Update{}, errors.New("full update output must be valid UTF-8")
		}
		if uint64(len(result.output)) > maxUint32 {
			return Update{}, errors.New("full update output is too large")
		}
		if result.output == nil {
			result.output = []byte{}
		}
		return Update{Full: result.output}, nil
	case resultPartialUpdate:
		if err := validateEdits(source, result.edits); err != nil {
			return Update{}, err
		}
		if result.edits == nil {
			result.edits = []TextEdit{}
		}
		return Update{Edits: result.edits}, nil
	case resultError:
		if result.err == nil {
			return Update{}, errors.New("formatter returned a nil error")
		}
		return Update{}, result.err
	default:
		return Update{}, errors.New("formatter returned an invalid result")
	}
}

func validateRanges(source []byte, ranges []TextRange) error {
	for index, textRange := range ranges {
		if textRange.Start > textRange.End {
			return fmt.Errorf("range %d has start after end", index)
		}
		if uint64(textRange.End) > uint64(len(source)) {
			return fmt.Errorf("range %d extends past source length", index)
		}
		if !isUTF8Boundary(source, textRange.Start) || !isUTF8Boundary(source, textRange.End) {
			return fmt.Errorf("range %d is not on UTF-8 boundaries", index)
		}
	}
	return nil
}

func validateEdits(source []byte, edits []TextEdit) error {
	if !utf8.Valid(source) {
		return errors.New("partial update source must be valid UTF-8")
	}
	if uint64(len(source)) > maxUint32 {
		return errors.New("partial update source is too large")
	}
	if uint64(len(edits)) > maxUint32 {
		return errors.New("partial update has too many edits")
	}

	cursor := uint32(0)
	for index, edit := range edits {
		start := edit.Range.Start
		end := edit.Range.End

		if start > end {
			return fmt.Errorf("partial update edit %d has start after end", index)
		}
		if uint64(end) > uint64(len(source)) {
			return fmt.Errorf("partial update edit %d extends past source length", index)
		}
		if start < cursor {
			return fmt.Errorf("partial update edit %d is out of order or overlaps a previous edit", index)
		}
		if !isUTF8Boundary(source, start) || !isUTF8Boundary(source, end) {
			return fmt.Errorf("partial update edit %d range is not on UTF-8 boundaries", index)
		}
		if !utf8.ValidString(edit.Text) {
			return fmt.Errorf("partial update edit %d text must be valid UTF-8", index)
		}

		textLength := uint64(len(edit.Text))
		if textLength > maxUint32 {
			return fmt.Errorf("partial update edit %d text is too large", index)
		}
		cursor = end
	}
	return nil
}

func isUTF8Boundary(source []byte, offset uint32) bool {
	if offset == 0 || uint64(offset) == uint64(len(source)) {
		return true
	}
	return utf8.RuneStart(source[int(offset)])
}
