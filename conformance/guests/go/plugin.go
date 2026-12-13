//go:build !bridge_host

package main

import bridge "github.com/wasm-fmt/bridge/fdk-go"

func init() { bridge.Export(bridge.NewConfigRangeEngine[conformanceConfig](conformanceFormatter{})) }
