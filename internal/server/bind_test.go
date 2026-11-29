package server

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/rakunlabs/ada"
)

func TestBindLimitsBody(t *testing.T) {
	for _, c := range []struct {
		name string
		body string
		code int
	}{
		{"small", `{"name":"x"}`, 0},
		{"bad json", `{"name":`, http.StatusBadRequest},
		{"too large", `{"name":"` + strings.Repeat("a", maxJSONBody) + `"}`, http.StatusRequestEntityTooLarge},
	} {
		req := httptest.NewRequest(http.MethodPost, "/", strings.NewReader(c.body))
		req.Header.Set("Content-Type", "application/json")
		ctx := &ada.Context{Request: req, Response: httptest.NewRecorder()}
		var in struct {
			Name string `json:"name"`
		}
		err := bind(ctx, &in)
		if c.code == 0 {
			if err != nil || in.Name != "x" {
				t.Errorf("%s: %v %q", c.name, err, in.Name)
			}
			continue
		}
		var he *ada.HTTPError
		if !errors.As(err, &he) || he.Code != c.code {
			t.Errorf("%s: err = %v, want HTTP %d", c.name, err, c.code)
		}
	}
}
