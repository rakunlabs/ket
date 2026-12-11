package parts

import (
	"archive/zip"
	"bytes"
	"net/http"
	"strings"
	"testing"
)

func TestFromZip(t *testing.T) {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, n := range []string{"board/XIAO v15.step", "render.png"} {
		w, _ := zw.Create(n)
		_, _ = w.Write([]byte("ISO-10303-21;\n" + n))
	}
	_ = zw.Close()

	got, err := fromZip(buf.Bytes(), "")
	if err != nil || !strings.Contains(string(got), "XIAO v15.step") {
		t.Fatalf("single model: %q %v", got, err)
	}
	if got, err = fromZip(buf.Bytes(), "XIAO v15.step"); err != nil || !looksLikeModel(got) {
		t.Fatalf("by base name: %q %v", got, err)
	}
	if _, err = fromZip(buf.Bytes(), "nope.step"); err == nil || !strings.Contains(err.Error(), "board/XIAO v15.step") {
		t.Fatalf("missing file should list the models: %v", err)
	}
}

func TestLooksLikeModel(t *testing.T) {
	for _, c := range []struct {
		in   []byte
		want bool
	}{
		{[]byte("ISO-10303-21;\nHEADER;"), true},
		{[]byte("solid cube\nfacet normal"), true},
		{[]byte("<html>not found</html>"), false},
		{append(append(make([]byte, 80), 1, 0, 0, 0), make([]byte, 50)...), true},
	} {
		if got := looksLikeModel(c.in); got != c.want {
			t.Errorf("looksLikeModel(%q) = %v", c.in[:min(len(c.in), 20)], got)
		}
	}
}

func TestAssetRefusesOtherHosts(t *testing.T) {
	s := &Service{}
	if _, err := s.Asset(t.Context(), "https://example.com/x.step"); err == nil || !strings.Contains(err.Error(), "not allowed") {
		t.Fatalf("want host refusal, got %v", err)
	}
	if _, err := s.Asset(t.Context(), "http://raw.githubusercontent.com/x.step"); err == nil || !strings.Contains(err.Error(), "https") {
		t.Fatalf("want https refusal, got %v", err)
	}
}

func TestAssetRedirectStaysOnAllowedHosts(t *testing.T) {
	for _, c := range []struct {
		url string
		ok  bool
	}{
		{"https://objects.githubusercontent.com/x.step", true},
		{"https://169.254.169.254/latest/meta-data", false},
		{"http://raw.githubusercontent.com/x.step", false},
		{"https://localhost/x", false},
	} {
		req, _ := http.NewRequest(http.MethodGet, c.url, nil)
		err := checkAssetRedirect(req, []*http.Request{{}})
		if (err == nil) != c.ok {
			t.Errorf("%s: err = %v, want ok %v", c.url, err, c.ok)
		}
	}
	req, _ := http.NewRequest(http.MethodGet, "https://github.com/x", nil)
	if checkAssetRedirect(req, make([]*http.Request, 10)) == nil {
		t.Error("ten redirects must stop")
	}
}

func TestGLBUpload(t *testing.T) {
	// 12-byte header whose length field (20) matches the 20 bytes.
	glb := []byte("glTF\x02\x00\x00\x00\x14\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00")
	if _, err := CheckUpload("tree.glb", glb); err != nil {
		t.Fatalf("a GLB is a model: %v", err)
	}
	if _, err := CheckUpload("tree.glb", glb[:16]); err == nil {
		t.Fatal("a GLB whose length field does not match is not taken")
	}
	if err := CheckUploadName("tree.gltf"); err == nil {
		t.Fatal(".gltf (text, with side files) is not an upload format")
	}
}
