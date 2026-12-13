package bridge

import (
	"bytes"
	"errors"
	"testing"
)

type prefixFormatter struct{ decodes int }

func (f *prefixFormatter) DecodeConfig(raw []byte) (string, error) {
	f.decodes++
	if string(raw) == "invalid" {
		return "", errors.New("invalid config")
	}
	prefix := string(raw)
	clear(raw)
	return prefix, nil
}

func (*prefixFormatter) DefaultConfig() string { return "default:" }
func (*prefixFormatter) Format(source []byte, _ *string, config string) FormatResult {
	return FullUpdate(append([]byte(config), source...))
}

func TestTypedConfigLifetime(t *testing.T) {
	formatter := &prefixFormatter{}
	engine := NewConfigEngine[string](formatter)
	source := []byte("x")
	id := uint32(1)
	check := func(req Request, want string) {
		t.Helper()
		req.Source = source
		update, err := engine.FormatRequest(req)
		if err != nil || string(update.Full) != want {
			t.Fatalf("expected %q, got %q (%v)", want, update.Full, err)
		}
	}
	check(Request{}, "default:x")
	check(Request{InlineConfig: []byte{}}, "x")
	if err := engine.RegisterConfigBytes(id, []byte("invalid")); err == nil {
		t.Fatal("accepted invalid configuration")
	}
	raw := []byte("prefix:")
	if err := engine.RegisterConfigBytes(id, raw); err != nil {
		t.Fatal(err)
	}
	if string(raw) != "prefix:" {
		t.Fatal("config decoder mutated its caller's buffer")
	}
	if engine.RegisterConfigBytes(id, nil) == nil {
		t.Fatal("replaced a live configuration")
	}
	registered := Request{RegisteredConfig: &id}
	check(registered, "prefix:x")
	check(registered, "prefix:x")
	if formatter.decodes != 3 {
		t.Fatalf("decoded configuration %d times", formatter.decodes)
	}
	engine.ReleaseConfig(id)
	if _, err := engine.FormatRequest(registered); err == nil {
		t.Fatal("accepted released configuration")
	}
}

func TestTypedUpdateVariants(t *testing.T) {
	for _, tt := range []struct {
		result      FormatResult
		full, edits bool
	}{
		{Unchanged(), false, false},
		{FullUpdate(nil), true, false},
		{PartialUpdate(nil), false, true},
	} {
		engine := NewEngine(fixedResultFormatter{result: tt.result})
		update, err := engine.FormatRequest(Request{})
		if err != nil || (update.Full != nil) != tt.full || (update.Edits != nil) != tt.edits {
			t.Fatalf("lost explicit update variant: %#v, %v", update, err)
		}
	}
}

func TestTypedRequestProtectsOriginalSource(t *testing.T) {
	engine := NewEngine(mutatingPartialFormatter{})
	source := []byte("é")
	if _, err := engine.FormatRequest(Request{Source: source}); err == nil {
		t.Fatal("accepted edit splitting original UTF-8")
	}
	if !bytes.Equal(source, []byte("é")) {
		t.Fatal("formatter mutated original input")
	}
	if _, err := engine.FormatRequest(Request{Ranges: []TextRange{}}); err == nil {
		t.Fatal("ignored unsupported empty range request")
	}
	if _, err := engine.FormatRequest(Request{InlineConfig: []byte{}}); err == nil {
		t.Fatal("ignored unsupported empty configuration")
	}
}
