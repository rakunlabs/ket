package parts

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const ldHeader = "0 !LDRAW_ORG Part UPDATE 2004-03\n0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt\n"

func TestLDrawBundle(t *testing.T) {
	files := map[string]string{
		"/parts/3001.dat":      "0 Brick  2 x  4\n" + ldHeader + "1 16 0 0 0 1 0 0 0 1 0 0 0 1 s\\3001s01.dat\n",
		"/parts/s/3001s01.dat": "0 ~Brick 2 x 4 sub\n" + ldHeader + "1 16 10 0 0 1 0 0 0 1 0 0 0 1 stud.dat\n1 16 -10 0 0 1 0 0 0 1 0 0 0 1 STUD.DAT\n",
		"/p/stud.dat":          "0 Stud\n" + ldHeader + "3 16 0 0 0 1 0 0 0 0 1\n",
		"/parts/9999.dat":      "0 Bad\n0 !LDRAW_ORG Unofficial_Part\n0 !LICENSE Licensed under CC BY 4.0\n",
		"/parts/8888.dat":      "0 No license\n0 !LDRAW_ORG Part\n",
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if f, ok := files[r.URL.Path]; ok {
			_, _ = w.Write([]byte(f))
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()
	s := &Service{http: srv.Client(), ldrawBase: []string{srv.URL + "/"}}

	b, err := s.LDraw(t.Context(), "3001.DAT")
	if err != nil {
		t.Fatal(err)
	}
	if b.Main != "parts/3001.dat" || len(b.Files) != 3 || b.Files["p/stud.dat"] == "" || !strings.Contains(b.Attribution, "LDraw") {
		t.Fatalf("bundle: %+v", b)
	}
	if _, err := s.LDraw(t.Context(), "9999"); err == nil || !strings.Contains(err.Error(), "unofficial") {
		t.Fatalf("want unofficial refusal, got %v", err)
	}
	if _, err := s.LDraw(t.Context(), "8888"); err == nil || !strings.Contains(err.Error(), "license") {
		t.Fatalf("want license refusal, got %v", err)
	}
	if _, err := s.LDraw(t.Context(), "1234"); err == nil || !strings.Contains(err.Error(), "not in the official LDraw library") {
		t.Fatalf("want missing part, got %v", err)
	}
	if _, err := s.LDraw(t.Context(), "../etc"); err == nil {
		t.Fatal("want bad name refusal")
	}
}
