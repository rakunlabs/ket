package server

import (
	"strings"
	"testing"
	"testing/fstest"
)

func TestARHTML(t *testing.T) {
	ui := fstest.MapFS{"ar.html": {Data: []byte(`<html><head><script src="./assets/ar.js"></script></head></html>`)}}
	for base, want := range map[string]string{"": `<head><base href="/"><script`, "/ket": `<head><base href="/ket/"><script`} {
		got, err := arHTML(ui, base)
		if err != nil {
			t.Fatal(err)
		}
		if !strings.Contains(string(got), want) {
			t.Errorf("base %q: %s", base, got)
		}
	}
	if _, err := arHTML(nil, ""); err == nil {
		t.Error("no UI built: want an error")
	}
}
