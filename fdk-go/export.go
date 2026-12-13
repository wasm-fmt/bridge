package bridge

type formatter interface {
	RegisterConfigBytes(uint32, []byte) error
	ReleaseConfig(uint32)
	FormatRequest(Request) (Update, error)
}

var engine formatter

// Export binds a formatter to this instance's resource table.
func Export[C any](guest *Engine[C]) {
	if guest == nil || engine != nil {
		panic("expected exactly one formatter per instance")
	}
	engine = guest
}
