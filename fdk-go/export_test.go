package bridge

import "testing"

type plainFormatter struct{}

func (plainFormatter) Format([]byte, *string) FormatResult { return Unchanged() }

func TestExportBindsOneEngine(t *testing.T) {
	t.Cleanup(func() { engine = nil })
	first := NewEngine(plainFormatter{})
	Export(first)
	if engine != first {
		t.Fatal("guest was not bound")
	}
	defer func() {
		if recover() == nil || engine != first {
			t.Fatal("a second export replaced the instance")
		}
	}()
	Export(NewEngine(plainFormatter{}))
}
