package parts

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/rakunlabs/ket/internal/store"
)

// LDraw parts come from the official LDraw.org library (CC BY 4.0 / CC BY
// 2.0 / CC0: attribution to "The LDraw Parts Library"). A part is a tree of
// files (the part, its subparts and primitives); Bundle fetches the whole
// tree once, caches every file and answers it as one JSON object, so the
// browser can build the part without further requests.

var ldrawSources = []string{
	"https://library.ldraw.org/library/official/",
	// A version-controlled mirror of the same library, when the first is busy.
	"https://raw.githubusercontent.com/pybricks/ldraw/master/",
}

var (
	ldrawPartRe = regexp.MustCompile(`^[a-z0-9][a-z0-9_-]{0,24}$`)
	ldrawRefRe  = regexp.MustCompile(`^[a-z0-9_-]+(/[a-z0-9_-]+)*\.dat$`)
)

const (
	maxLDrawFiles = 800
	maxLDrawBytes = 24 << 20
)

// LDrawBundle is a part with every file it uses, by library path
// ("parts/3001.dat", "parts/s/3001s01.dat", "p/stud.dat").
type LDrawBundle struct {
	Part  string            `json:"part"`
	Main  string            `json:"main"`
	Files map[string]string `json:"files"`
	// Attribution the license asks for.
	Attribution string `json:"attribution"`
}

const LDrawAttribution = "Part geometry from The LDraw Parts Library (ldraw.org), CC BY 4.0. LEGO® is a trademark of the LEGO Group, which does not sponsor, authorize or endorse this software."

// LDrawPartName cleans a part number ("3001", "3001.dat", "32524") and says what is wrong with a bad one.
func LDrawPartName(raw string) (string, error) {
	p := strings.TrimSuffix(strings.ToLower(strings.TrimSpace(raw)), ".dat")
	if !ldrawPartRe.MatchString(p) {
		return "", fmt.Errorf("%q is not an LDraw part number; use the number printed on the part or in find_bricks, e.g. \"3001\" or \"32524\"", raw)
	}

	return p, nil
}

// LDraw answers a part and all its subfiles.
func (s *Service) LDraw(ctx context.Context, part string) (*LDrawBundle, error) {
	part, err := LDrawPartName(part)
	if err != nil {
		return nil, err
	}
	b := &LDrawBundle{Part: part, Main: "parts/" + part + ".dat", Files: map[string]string{}, Attribution: LDrawAttribution}
	size := 0
	todo := []string{part + ".dat"}
	seen := map[string]bool{}
	for len(todo) > 0 {
		ref := todo[len(todo)-1]
		todo = todo[:len(todo)-1]
		if seen[ref] {
			continue
		}
		seen[ref] = true
		path, text, err := s.ldrawFile(ctx, ref)
		if err != nil {
			if ref == part+".dat" {
				return nil, fmt.Errorf("part %s: %w", part, err)
			}
			return nil, fmt.Errorf("part %s uses %s: %w", part, ref, err)
		}
		if _, ok := b.Files[path]; ok {
			continue
		}
		if err := checkLDrawLicense(path, text); err != nil {
			return nil, err
		}
		b.Files[path] = text
		size += len(text)
		if len(b.Files) > maxLDrawFiles || size > maxLDrawBytes {
			return nil, fmt.Errorf("part %s is too large (more than %d files or %d MB)", part, maxLDrawFiles, maxLDrawBytes>>20)
		}
		for _, r := range LDrawRefs(text) {
			if !seen[r] {
				todo = append(todo, r)
			}
		}
	}

	return b, nil
}

// LDrawRefs lists the files a file uses (type 1 lines), as cleaned refs.
func LDrawRefs(text string) []string {
	var out []string
	for _, line := range strings.Split(text, "\n") {
		f := strings.Fields(line)
		if len(f) < 15 || f[0] != "1" {
			continue
		}
		out = append(out, cleanRef(strings.Join(f[14:], " ")))
	}

	return out
}

func cleanRef(r string) string {
	return strings.ToLower(strings.ReplaceAll(strings.TrimSpace(r), "\\", "/"))
}

// checkLDrawLicense accepts official files under a license that allows redistribution.
func checkLDrawLicense(path, text string) error {
	license := ""
	for _, line := range strings.SplitN(text, "\n", 40) {
		l := strings.TrimSpace(line)
		if strings.HasPrefix(l, "0 !LDRAW_ORG") && strings.Contains(strings.ToLower(l), "unofficial") {
			return fmt.Errorf("%s is an unofficial LDraw file; only parts of the official library can be used", path)
		}
		if strings.HasPrefix(l, "0 !LICENSE") {
			license = l
		}
	}
	for _, ok := range []string{"CC BY", "CCAL", "CC0"} {
		if strings.Contains(license, ok) {
			return nil
		}
	}
	if license == "" {
		return fmt.Errorf("%s has no license line; it cannot be redistributed", path)
	}

	return fmt.Errorf("%s has a license Ket cannot use (%s)", path, strings.TrimPrefix(license, "0 !LICENSE "))
}

// ldrawFile finds a ref in parts/ or p/ (the LDraw search order), from the cache or the library.
func (s *Service) ldrawFile(ctx context.Context, ref string) (string, string, error) {
	ref = cleanRef(ref)
	if !ldrawRefRe.MatchString(ref) || strings.Contains(ref, "..") {
		return "", "", fmt.Errorf("%q is not an LDraw file name", ref)
	}
	var lastErr error
	for _, dir := range []string{"parts/", "p/"} {
		path := dir + ref
		text, err := s.ldrawPath(ctx, path)
		if err == nil {
			return path, text, nil
		}
		if !errors.Is(err, store.ErrNotFound) {
			lastErr = err
		}
	}
	if lastErr != nil {
		return "", "", lastErr
	}

	return "", "", fmt.Errorf("%s is not in the official LDraw library; check the part number", ref)
}

const ldrawMissing = "!missing"

// ldrawPath reads one library path; store.ErrNotFound when no source has it.
func (s *Service) ldrawPath(ctx context.Context, path string) (string, error) {
	key := "ldraw:" + path
	if s.store != nil {
		if data, err := s.store.Asset(ctx, key); err == nil {
			if string(data) == ldrawMissing {
				return "", store.ErrNotFound
			}
			return string(data), nil
		} else if !errors.Is(err, store.ErrNotFound) {
			return "", err
		}
	}
	var lastErr error
	missing := 0
	for _, src := range s.ldrawSources() {
		text, err := s.ldrawGet(ctx, src+path)
		if err == nil {
			if s.store != nil {
				if err := s.store.SaveAsset(ctx, key, []byte(text)); err != nil {
					return "", err
				}
			}
			return text, nil
		}
		if errors.Is(err, store.ErrNotFound) {
			missing++
			continue
		}
		lastErr = err
	}
	if missing == len(s.ldrawSources()) {
		// Remember what is not there: refs are tried in parts/ first, then p/.
		if s.store != nil {
			_ = s.store.SaveAsset(ctx, key, []byte(ldrawMissing))
		}
		return "", store.ErrNotFound
	}
	if lastErr == nil {
		lastErr = store.ErrNotFound
	}

	return "", lastErr
}

func (s *Service) ldrawSources() []string {
	if len(s.ldrawBase) > 0 {
		return s.ldrawBase
	}

	return ldrawSources
}

func (s *Service) ldrawGet(ctx context.Context, url string) (string, error) {
	client := s.http
	if client == nil {
		client = &http.Client{Timeout: 20 * time.Second}
	}
	wait := 500 * time.Millisecond
	for attempt := 0; ; attempt++ {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
		if err != nil {
			return "", err
		}
		req.Header.Set("User-Agent", userAgent)
		resp, err := client.Do(req)
		if err != nil {
			return "", fmt.Errorf("download %s; %w", url, err)
		}
		body, err := io.ReadAll(io.LimitReader(resp.Body, 4<<20))
		resp.Body.Close()
		if err != nil {
			return "", fmt.Errorf("read %s; %w", url, err)
		}
		switch {
		case resp.StatusCode == http.StatusOK:
			text := string(body)
			// The library answers missing files with an HTML page on some paths.
			if strings.HasPrefix(strings.TrimSpace(text), "<") {
				return "", store.ErrNotFound
			}
			return strings.ReplaceAll(text, "\r\n", "\n"), nil
		case resp.StatusCode == http.StatusNotFound:
			return "", store.ErrNotFound
		case (resp.StatusCode == http.StatusTooManyRequests || resp.StatusCode >= 500) && attempt < 4:
			d := wait
			if s, err := strconv.Atoi(resp.Header.Get("Retry-After")); err == nil && s > 0 && s <= 30 {
				d = time.Duration(s) * time.Second
			}
			select {
			case <-ctx.Done():
				return "", ctx.Err()
			case <-time.After(d):
			}
			wait *= 2
		default:
			return "", fmt.Errorf("download %s: the server answered %s", url, resp.Status)
		}
	}
}
