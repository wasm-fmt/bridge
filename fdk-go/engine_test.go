package bridge

import (
	"bytes"
	"testing"
)

type testConfig struct{}

type mutatingConfigFormatter struct{}

func (mutatingConfigFormatter) DecodeConfig(config []byte) (testConfig, error) {
	for index := range config {
		config[index] = 'x'
	}
	if cap(config) > len(config) {
		expanded := config[:cap(config)]
		for index := len(config); index < len(expanded); index++ {
			expanded[index] = 'x'
		}
	}
	return testConfig{}, nil
}

func (mutatingConfigFormatter) DefaultConfig() testConfig {
	return testConfig{}
}

func (mutatingConfigFormatter) Format(
	source []byte,
	path *string,
	config testConfig,
) FormatResult {
	return Unchanged()
}

type noConfigFormatter struct{}

func (noConfigFormatter) Format(source []byte, filename *string) FormatResult {
	return Unchanged()
}

type fixedResultFormatter struct {
	result FormatResult
}

func (formatter fixedResultFormatter) Format(source []byte, filename *string) FormatResult {
	return formatter.result
}

type mutatingPartialFormatter struct{}

func (mutatingPartialFormatter) Format(source []byte, filename *string) FormatResult {
	copy(source, "ab")
	return PartialUpdate([]TextEdit{
		{Range: TextRange{Start: 1, End: 2}, Text: "x"},
	})
}

func TestInlineConfigDecoderCannotMutateRequestFields(t *testing.T) {
	engine := NewConfigEngine[testConfig](mutatingConfigFormatter{})
	buffer := []byte("configsource")
	_, err := engine.FormatRequest(Request{InlineConfig: buffer[:6], Source: buffer[6:]})
	if err != nil || !bytes.Equal(buffer, []byte("configsource")) {
		t.Fatalf("request fields changed: %q, %v", buffer, err)
	}
}

func TestNoConfigFormatterRejectsConfiguration(t *testing.T) {
	engine := NewEngine(noConfigFormatter{})
	if _, err := engine.FormatRequest(Request{InlineConfig: []byte{}}); err == nil {
		t.Fatal("accepted an inline configuration")
	}
	if err := engine.RegisterConfigBytes(1, nil); err == nil {
		t.Fatal("registered a configuration")
	}
}

func TestFormatterRejectsStructurallyInvalidEdits(t *testing.T) {
	cases := []struct {
		source []byte
		edits  []TextEdit
	}{
		{source: []byte{0xff}},
		{source: []byte("abc"), edits: []TextEdit{{Range: TextRange{Start: 2, End: 1}}}},
		{source: []byte("abc"), edits: []TextEdit{{Range: TextRange{Start: 0, End: 4}}}},
		{source: []byte("é"), edits: []TextEdit{{Range: TextRange{Start: 1, End: 2}}}},
		{source: []byte("abc"), edits: []TextEdit{
			{Range: TextRange{Start: 0, End: 2}},
			{Range: TextRange{Start: 1, End: 3}},
		}},
		{source: []byte("abc"), edits: []TextEdit{{
			Range: TextRange{Start: 0, End: 0},
			Text:  string([]byte{0xff}),
		}}},
	}

	for index, test := range cases {
		if err := validateEdits(test.source, test.edits); err == nil {
			t.Fatalf("case %d: expected invalid partial update to fail", index)
		}
	}
}

func TestEngineRejectsInvalidFullUpdateUTF8(t *testing.T) {
	engine := NewEngine(fixedResultFormatter{result: FullUpdate([]byte{0xff})})
	if _, err := engine.FormatRequest(Request{}); err == nil {
		t.Fatal("accepted an invalid full update")
	}
}

func TestInvalidRequestFields(t *testing.T) {
	engine := NewConfigEngine[string](&prefixFormatter{})
	id := uint32(1)
	invalid := string([]byte{0xff})
	for _, request := range []Request{
		{Source: []byte{0xff}},
		{Filename: &invalid},
		{InlineConfig: []byte{}, RegisteredConfig: &id},
		{RegisteredConfig: &id},
	} {
		if _, err := engine.FormatRequest(request); err == nil {
			t.Fatalf("accepted invalid request %+v", request)
		}
	}
}

func TestInvalidRanges(t *testing.T) {
	for _, span := range []TextRange{{1, 0}, {0, 4}, {1, 2}, {0, 1}} {
		if err := validateRanges([]byte("éx"), []TextRange{span}); err == nil {
			t.Fatalf("accepted invalid byte range %+v", span)
		}
	}
}
