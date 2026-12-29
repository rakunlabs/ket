package parts

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"path"
	"regexp"
	"strings"

	"github.com/rakunlabs/ket/internal/store"
)

// Hosts that 3D models (STEP, STL) may be downloaded from: open part
// libraries and vendor download servers. Anything else is refused so the
// server is not an open proxy.
var assetHosts = map[string]bool{
	"raw.githubusercontent.com":            true,
	"github.com":                           true,
	"objects.githubusercontent.com":        true,
	"release-assets.githubusercontent.com": true,
	"codeload.github.com":                  true,
	"gitlab.com":                           true,
	"files.seeedstudio.com":                true,
	"cdn.sparkfun.com":                     true,
	"cdn-learn.adafruit.com":               true,
}

// checkAssetRedirect keeps every redirect of a model download on the
// allowed hosts, so an allowed URL cannot bounce the server elsewhere.
func checkAssetRedirect(req *http.Request, via []*http.Request) error {
	if len(via) >= 10 {
		return errors.New("too many redirects")
	}
	if req.URL.Scheme != "https" || !assetHosts[strings.ToLower(req.URL.Hostname())] {
		return fmt.Errorf("the download redirects to %q, which is not an allowed model host (%s)", req.URL.Host, strings.Join(AssetHosts(), ", "))
	}

	return nil
}

const (
	maxAssetDownload = 64 << 20
	maxAssetFile     = 48 << 20
)

// AssetHosts lists the allowed hosts, for error messages.
func AssetHosts() []string {
	out := make([]string, 0, len(assetHosts))
	for h := range assetHosts {
		out = append(out, h)
	}

	return out
}

// Asset downloads a model file once and caches it. rawURL may end in
// "#path/in/archive.step" to take one file out of a zip; without it a zip
// must hold exactly one .step/.stp/.stl file.
func (s *Service) Asset(ctx context.Context, rawURL string) ([]byte, error) {
	src, inner, _ := strings.Cut(strings.TrimSpace(rawURL), "#")
	u, err := url.Parse(src)
	if err != nil || u.Scheme != "https" || u.Host == "" {
		return nil, fmt.Errorf("%q is not an https URL", rawURL)
	}
	if !assetHosts[strings.ToLower(u.Hostname())] {
		return nil, fmt.Errorf("models can only be downloaded from %s; host %q is not allowed", strings.Join(AssetHosts(), ", "), u.Hostname())
	}
	key := u.String()
	if inner != "" {
		key += "#" + inner
	}

	if data, err := s.store.Asset(ctx, key); err == nil {
		return data, nil
	} else if !errors.Is(err, store.ErrNotFound) {
		return nil, err
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	client := &http.Client{Timeout: s.http.Timeout * 6, Transport: s.http.Transport, CheckRedirect: checkAssetRedirect}
	resp, err := client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("download %s; %w", u, err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("download %s: the server answered %s", u, resp.Status)
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxAssetDownload+1))
	if err != nil {
		return nil, fmt.Errorf("read %s; %w", u, err)
	}
	if len(raw) > maxAssetDownload {
		return nil, fmt.Errorf("%s is larger than %d MB", u, maxAssetDownload>>20)
	}

	data := raw
	if strings.EqualFold(path.Ext(u.Path), ".3mf") {
		// A 3MF is itself a zip; the browser picks objects out of it.
		if _, err := CheckUpload(path.Base(u.Path), raw); err != nil {
			return nil, err
		}
	} else if bytes.HasPrefix(raw, []byte("PK\x03\x04")) {
		if data, err = fromZip(raw, inner); err != nil {
			return nil, fmt.Errorf("%s: %w", u, err)
		}
	} else if inner != "" {
		return nil, fmt.Errorf("%s is not a zip, so #%s cannot be taken out of it", u, inner)
	}
	if !strings.EqualFold(path.Ext(u.Path), ".3mf") && !looksLikeModel(data) {
		return nil, fmt.Errorf("%s is not a STEP, STL, GLB, OBJ, PLY, SVG or DXF file", rawURL)
	}

	if err := s.store.SaveAsset(ctx, key, data); err != nil {
		return nil, err
	}

	return data, nil
}

func isModelName(n string) bool {
	switch strings.ToLower(path.Ext(n)) {
	case ".step", ".stp", ".stl", ".3mf", ".glb", ".obj", ".ply", ".svg", ".dxf":
		return true
	}

	return false
}

// isFabZip: a zip of fabrication files, for compare_fab, verify_fab and render_fab.
func isFabZip(n string) bool { return strings.EqualFold(path.Ext(n), ".zip") }

// maxFabText is how much of a zip entry is read to recognize a Gerber file.
const maxFabText = 64 << 10

// hasGerber says whether a zip holds at least one RS-274X file.
func hasGerber(data []byte) (bool, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return false, fmt.Errorf("read zip; %w", err)
	}
	for _, f := range zr.File {
		if f.FileInfo().IsDir() {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return false, fmt.Errorf("open %s; %w", f.Name, err)
		}
		head, err := io.ReadAll(io.LimitReader(rc, maxFabText))
		rc.Close()
		if err != nil {
			return false, fmt.Errorf("read %s; %w", f.Name, err)
		}
		if bytes.Contains(head, []byte("%FS")) && bytes.Contains(head, []byte("%MO")) {
			return true, nil
		}
	}

	return false, nil
}

// MaxUpload is the largest file PostgreSQL can keep in one value (1 GB with
// the message around it); there is no limit of our own.
const MaxUpload = 1000 << 20

// AssetScheme prefixes uploaded files in import URLs: ket:asset/<id>/<name>.
const AssetScheme = "ket:asset/"

// UploadID returns the upload id of a ket:asset/<id>/<name> URL.
func UploadID(rawURL string) (string, bool) {
	rest, ok := strings.CutPrefix(rawURL, AssetScheme)
	if !ok {
		return "", false
	}
	id, _, _ := strings.Cut(rest, "/")
	id, _, _ = strings.Cut(id, "#")

	return id, id != ""
}

// UploadURL is the import URL of an uploaded file. Names are cleaned at
// upload; older ones may hold "#", which would start a fragment.
func UploadURL(id, name string) string {
	return AssetScheme + id + "/" + strings.ReplaceAll(name, "#", "_")
}

var unsafeName = regexp.MustCompile(`[^A-Za-z0-9._\- ()'+,]+`)

// CleanUploadName keeps a file name usable in a ket:asset URL: no folders,
// and characters that would need escaping (#, %, ?, /...) become "_".
func CleanUploadName(raw string) (string, error) {
	name := path.Base(strings.ReplaceAll(strings.TrimSpace(raw), "\\", "/"))
	name = strings.TrimSpace(unsafeName.ReplaceAllString(name, "_"))
	if name == "" || name == "." || strings.HasPrefix(name, ".") {
		return "", fmt.Errorf("%q is not a file name: give the name with its extension, e.g. \"case.3mf\"", raw)
	}
	// The extension is one of the short model ones, so cutting the stem stays in range.
	if err := CheckUploadName(name); err != nil {
		return "", err
	}
	if len(name) > 200 {
		ext := path.Ext(name)
		name = name[:200-len(ext)] + ext
	}

	return name, nil
}

// CheckUploadName says whether a file name is one import (or a profile) can read.
func CheckUploadName(name string) error {
	if !isModelName(name) && !isFabZip(name) {
		return fmt.Errorf("%q is not a model file: upload .stl, .3mf, .step, .stp, .glb (glTF binary from Blender, a game engine or a 3D generator), .obj or .ply for import, a .svg/.dxf drawing for an extrude profile, or a .zip of Gerber files for compare_fab", name)
	}

	return nil
}

// UploadAnswer is what an upload answers: the url for import, and a 3MF's objects.
func UploadAnswer(id, name string, size int64, objects []ThreeMFObject) map[string]any {
	url := UploadURL(id, name)
	out := map[string]any{"id": id, "name": name, "url": url, "bytes": size}
	if len(objects) > 0 {
		out["objects"] = objects
		out["note"] = "import one object with url#<id>, e.g. " + url + "#" + objects[0].ID
	}

	return out
}

// CheckUpload says whether data is a model file that import can read; for
// a 3MF it also lists the objects (what import takes with #<id>).
func CheckUpload(name string, data []byte) ([]ThreeMFObject, error) {
	if err := CheckUploadName(name); err != nil {
		return nil, err
	}
	if len(data) == 0 {
		return nil, fmt.Errorf("%s is empty", name)
	}
	if len(data) > MaxUpload {
		return nil, fmt.Errorf("%s is larger than %d MB", name, MaxUpload>>20)
	}
	if strings.EqualFold(path.Ext(name), ".3mf") {
		if !bytes.HasPrefix(data, []byte("PK\x03\x04")) {
			return nil, fmt.Errorf("%s is not a 3MF file (a 3MF is a zip archive)", name)
		}
		objs, err := ThreeMFObjects(data)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
		if len(objs) == 0 {
			return nil, fmt.Errorf("%s has no objects to print (no build items)", name)
		}

		return objs, nil
	}
	if isFabZip(name) {
		ok, err := hasGerber(data)
		if err != nil {
			return nil, fmt.Errorf("%s: %w", name, err)
		}
		if !ok {
			return nil, fmt.Errorf("%s has no Gerber files (RS-274X); a .zip is only taken as a set of fabrication files, upload models on their own", name)
		}

		return nil, nil
	}
	if !looksLikeModel(data) {
		return nil, fmt.Errorf("%s is not a STEP, STL, GLB, OBJ, PLY, SVG or DXF file", name)
	}

	return nil, nil
}

func fromZip(raw []byte, inner string) ([]byte, error) {
	zr, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	if err != nil {
		return nil, fmt.Errorf("read zip; %w", err)
	}
	var pick *zip.File
	var names []string
	for _, f := range zr.File {
		if f.FileInfo().IsDir() || !isModelName(f.Name) {
			continue
		}
		names = append(names, f.Name)
		if inner != "" && (f.Name == inner || path.Base(f.Name) == inner) {
			pick = f
		}
	}
	if inner == "" && len(names) == 1 {
		for _, f := range zr.File {
			if f.Name == names[0] {
				pick = f
			}
		}
	}
	if pick == nil {
		if inner == "" {
			return nil, fmt.Errorf("the zip holds %d model files (%s); add #<name> to the URL to pick one", len(names), strings.Join(names, ", "))
		}
		return nil, fmt.Errorf("no %q in the zip; it holds %s", inner, strings.Join(names, ", "))
	}
	if pick.UncompressedSize64 > maxAssetFile {
		return nil, fmt.Errorf("%s is larger than %d MB", pick.Name, maxAssetFile>>20)
	}
	rc, err := pick.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()

	return io.ReadAll(io.LimitReader(rc, maxAssetFile))
}

func looksLikeModel(b []byte) bool {
	// glTF binary: "glTF", version 2, total length.
	if len(b) >= 12 && string(b[:4]) == "glTF" {
		return int(b[8])|int(b[9])<<8|int(b[10])<<16|int(b[11])<<24 == len(b)
	}
	head := string(b[:min(len(b), 4096)])
	if strings.Contains(head[:min(len(head), 512)], "ISO-10303-21") {
		return true
	}
	trimmed := strings.TrimSpace(strings.TrimPrefix(head, "\ufeff"))
	if strings.HasPrefix(trimmed, "solid") {
		return true
	}
	// PLY: the magic word, then a format line.
	if strings.HasPrefix(trimmed, "ply\n") || strings.HasPrefix(trimmed, "ply\r\n") {
		return true
	}
	if looksLikeSVG(trimmed) || looksLikeDXF(trimmed) || looksLikeOBJ(trimmed, len(b) > len(head)) {
		return true
	}
	// Binary STL: 80-byte header, triangle count, 50 bytes per triangle.
	if len(b) >= 84 {
		n := int(b[80]) | int(b[81])<<8 | int(b[82])<<16 | int(b[83])<<24
		return 84+n*50 == len(b)
	}

	return false
}

// looksLikeSVG: an <svg> root, after an optional XML declaration, comments or doctype.
func looksLikeSVG(head string) bool {
	if !strings.HasPrefix(head, "<") {
		return false
	}
	i := strings.Index(head, "<svg")
	if i < 0 {
		return false
	}
	before := strings.ToLower(head[:i])
	// An HTML page with an inline icon is not a drawing.
	return !strings.Contains(before, "<html") && !strings.Contains(before, "<body")
}

// looksLikeDXF: ASCII DXF starts with group code 0 and a SECTION (or a 999 comment).
func looksLikeDXF(head string) bool {
	lines := strings.SplitN(strings.ReplaceAll(head, "\r\n", "\n"), "\n", 4)
	if len(lines) < 2 {
		return false
	}
	code, val := strings.TrimSpace(lines[0]), strings.TrimSpace(lines[1])
	return (code == "0" && val == "SECTION") || code == "999"
}

// looksLikeOBJ: lines of Wavefront statements, with at least one vertex.
// cut: head is the start of a longer file, so its last line may be cut off.
func looksLikeOBJ(head string, cut bool) bool {
	vertices := 0
	lines := strings.Split(head, "\n")
	if cut && len(lines) > 1 {
		lines = lines[:len(lines)-1]
	}
	for _, line := range lines {
		f := strings.Fields(line)
		if len(f) == 0 || strings.HasPrefix(f[0], "#") {
			continue
		}
		switch f[0] {
		case "v":
			vertices++
		case "vt", "vn", "vp", "f", "o", "g", "s", "l", "p", "mtllib", "usemtl":
		default:
			return false
		}
	}

	return vertices > 0
}

// UploadError is a file that cannot be uploaded as it is (name, type, size, content).
type UploadError struct{ Err error }

func (e *UploadError) Error() string { return e.Err.Error() }
func (e *UploadError) Unwrap() error { return e.Err }

// StoreUpload checks a model file and stores it in a project: what the
// Import model button, upload links and upload_asset all do. It answers
// the url to import it with, and a 3MF's objects.
func StoreUpload(ctx context.Context, st *store.Store, projectID, rawName string, data []byte, by string) (map[string]any, error) {
	name, err := CleanUploadName(rawName)
	if err != nil {
		return nil, &UploadError{err}
	}
	objs, err := CheckUpload(name, data)
	if err != nil {
		return nil, &UploadError{err}
	}
	var objJSON json.RawMessage
	if len(objs) > 0 {
		objJSON, _ = json.Marshal(objs)
	}
	sum := sha256.Sum256(data)
	up, err := st.SaveUpload(ctx, projectID, name, hex.EncodeToString(sum[:]), data, objJSON, by)
	if err != nil {
		return nil, err
	}

	return UploadAnswer(up.ID, up.Name, up.Size, objs), nil
}

// UploadView is an upload as listed: the url for import and a 3MF's objects.
func UploadView(u *store.Upload) map[string]any {
	out := map[string]any{"id": u.ID, "name": u.Name, "url": UploadURL(u.ID, u.Name), "bytes": u.Size, "created_at": u.CreatedAt.UTC().Format("2006-01-02T15:04:05Z")}
	if u.CreatedBy != "" {
		out["created_by"] = u.CreatedBy
	}
	if len(u.Objects) > 0 {
		out["objects"] = u.Objects
	}

	return out
}
