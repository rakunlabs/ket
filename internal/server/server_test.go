package server

import (
	"bytes"
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"net/url"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"
	"github.com/rakunlabs/ada/middleware/auth/identity"

	_ "github.com/jackc/pgx/v5/stdlib"

	"github.com/rakunlabs/ket/internal/catalog"
	"github.com/rakunlabs/ket/internal/config"
	"github.com/rakunlabs/ket/internal/hub"
	"github.com/rakunlabs/ket/internal/mcpserver"
	"github.com/rakunlabs/ket/internal/parts"
	"github.com/rakunlabs/ket/internal/settings"
	"github.com/rakunlabs/ket/internal/store"
)

// testServer runs the whole HTTP server (auth, routes, permissions) on a
// fresh database, so the first sign-up is the administrator.
func testServer(t *testing.T) (*Server, *httptest.Server) {
	t.Helper()
	dsn := os.Getenv("KET_TEST_DSN")
	if dsn == "" {
		t.Skip("KET_TEST_DSN is not set")
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)

	// A database of its own: accounts and settings start empty.
	admin, err := sql.Open("pgx", dsn)
	if err != nil {
		t.Fatal(err)
	}
	name := fmt.Sprintf("ket_server_test_%d", time.Now().UnixNano())
	if _, err := admin.ExecContext(ctx, "CREATE DATABASE "+name); err != nil {
		t.Skipf("cannot create a test database: %v", err)
	}
	t.Cleanup(func() {
		_, _ = admin.Exec("DROP DATABASE IF EXISTS " + name + " WITH (FORCE)")
		_ = admin.Close()
	})
	u, _ := url.Parse(dsn)
	u.Path = "/" + name

	st, err := store.New(ctx, config.Store{Postgres: config.Postgres{DSN: u.String(), MaxOpenConns: 4, Migrate: true}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(st.Close)
	set, err := settings.Load(ctx, st, settings.Settings{})
	if err != nil {
		t.Fatal(err)
	}
	cat, err := catalog.Load()
	if err != nil {
		t.Fatal(err)
	}
	h := hub.New(st, config.Hub{CallTimeout: time.Second})
	tools := mcpserver.NewTools(cat, h, st)
	s := &Server{cfg: &config.Config{}, Deps: Deps{Store: st, Hub: h, Tools: tools, Catalog: cat, Parts: parts.New(st), Tickets: parts.NewTickets(), Settings: set}}

	srv, closeAuth, err := s.setup(ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(closeAuth)
	ts := httptest.NewServer(srv.Mux)
	t.Cleanup(ts.Close)

	return s, ts
}

type client struct {
	t    *testing.T
	base string
	http *http.Client
}

func newClient(t *testing.T, ts *httptest.Server) *client {
	jar, _ := cookiejar.New(nil)
	return &client{t: t, base: ts.URL, http: &http.Client{Jar: jar, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}
}

func (c *client) do(method, path string, body any) (int, map[string]any) {
	c.t.Helper()
	var r io.Reader
	switch b := body.(type) {
	case nil:
	case []byte:
		r = bytes.NewReader(b)
	default:
		raw, _ := json.Marshal(b)
		r = bytes.NewReader(raw)
	}
	req, _ := http.NewRequest(method, c.base+path, r)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")
	// Same-origin, as the browser sends it.
	req.Header.Set("Origin", c.base)
	resp, err := c.http.Do(req)
	if err != nil {
		c.t.Fatal(err)
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(resp.Body)
	out := map[string]any{}
	_ = json.Unmarshal(raw, &out)
	if len(out) == 0 && len(raw) > 0 {
		out["raw"] = string(raw)
	}

	return resp.StatusCode, out
}

func (c *client) want(code int, method, path string, body any) map[string]any {
	c.t.Helper()
	got, out := c.do(method, path, body)
	if got != code {
		c.t.Fatalf("%s %s: status %d, want %d (%v)", method, path, got, code, out)
	}

	return out
}

func TestServerPermissions(t *testing.T) {
	s, ts := testServer(t)
	api := "/api/v1"

	anon := newClient(t, ts)
	anon.want(http.StatusUnauthorized, http.MethodGet, api+"/projects", nil)

	// The first account is the administrator; it makes the others.
	root := newClient(t, ts)
	root.want(http.StatusOK, http.MethodPost, "/login/register/local", map[string]any{"username": "root", "password": "longenough", "password_confirm": "longenough"})
	for _, u := range []struct{ name, role string }{{"alice", "editor"}, {"bob", "editor"}, {"vic", "viewer"}} {
		root.want(http.StatusCreated, http.MethodPost, "/api/admin/users", map[string]any{"username": u.name, "password": "longenough", "roles": []string{u.role}})
	}
	login := func(name string) *client {
		c := newClient(t, ts)
		c.want(http.StatusOK, http.MethodPost, "/login/pass/local", map[string]any{"username": name, "password": "longenough"})
		return c
	}
	alice, bob, vic := login("alice"), login("bob"), login("vic")

	// Role permissions: a viewer account cannot create projects or reach the admin API.
	vic.want(http.StatusForbidden, http.MethodPost, api+"/projects", map[string]any{"name": "nope"})
	alice.want(http.StatusForbidden, http.MethodGet, api+"/settings", nil)
	alice.want(http.StatusForbidden, http.MethodPost, api+"/groups", map[string]any{"name": "g"})

	p := alice.want(http.StatusCreated, http.MethodPost, api+"/projects", map[string]any{"name": "acl"})
	id, _ := p["id"].(string)
	if id == "" {
		t.Fatalf("create project: %v", p)
	}
	proj := api + "/projects/" + id

	// Project levels: strangers do not see it (404, not 403), members by role.
	bob.want(http.StatusNotFound, http.MethodGet, proj, nil)
	vic.want(http.StatusNotFound, http.MethodGet, proj, nil)
	alice.want(http.StatusNoContent, http.MethodPut, proj+"/members/vic", map[string]any{"role": "viewer"})
	alice.want(http.StatusNoContent, http.MethodPut, proj+"/members/bob", map[string]any{"role": "editor"})
	vic.want(http.StatusOK, http.MethodGet, proj, nil)
	vic.want(http.StatusForbidden, http.MethodPatch, proj, map[string]any{"name": "renamed"})
	bob.want(http.StatusNoContent, http.MethodPatch, proj, map[string]any{"name": "renamed"})
	// Only the owner shares and deletes.
	bob.want(http.StatusForbidden, http.MethodPut, proj+"/members/vic", map[string]any{"role": "editor"})
	bob.want(http.StatusForbidden, http.MethodDelete, proj, nil)
	// A member may leave by themselves, with only read permission.
	vic.want(http.StatusNoContent, http.MethodDelete, proj+"/members/vic", nil)
	vic.want(http.StatusNotFound, http.MethodGet, proj, nil)
	// But not remove someone else.
	alice.want(http.StatusNoContent, http.MethodPut, proj+"/members/vic", map[string]any{"role": "viewer"})
	vic.want(http.StatusForbidden, http.MethodDelete, proj+"/members/bob", nil)
	// The owner removes a member by username as well as by id.
	alice.want(http.StatusNoContent, http.MethodDelete, proj+"/members/vic", nil)
	vic.want(http.StatusNotFound, http.MethodGet, proj, nil)

	// Handing the project to bob: alice stays on as an editor, bob owns it.
	alice.want(http.StatusNoContent, http.MethodPut, proj+"/members/bob", map[string]any{"role": "owner"})
	alice.want(http.StatusForbidden, http.MethodDelete, proj, nil)
	alice.want(http.StatusNoContent, http.MethodPatch, proj, map[string]any{"description": "still an editor"})
	got := bob.want(http.StatusOK, http.MethodGet, proj, nil)
	if got["access"] != "owner" {
		t.Fatalf("bob after transfer: %v", got)
	}

	// Request bodies are limited.
	big := []byte(`{"name":"` + strings.Repeat("a", maxJSONBody) + `"}`)
	alice.want(http.StatusRequestEntityTooLarge, http.MethodPost, api+"/projects", big)
	alice.want(http.StatusBadRequest, http.MethodPost, api+"/projects", []byte(`{"name":`))

	// Upload links: the token is the permission, checked again against who made it.
	ctx := context.Background()
	asAlice := identity.WithContext(ctx, &identity.Identity{Subject: userID(t, s, "alice"), Roles: []string{"editor"}})
	token, _, err := s.Tickets.Issue(asAlice, id, "part.stl", "alice")
	if err != nil {
		t.Fatal(err)
	}
	stl := []byte("solid x\nfacet normal 0 0 1\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 1 0\nendloop\nendfacet\nendsolid x\n")
	anon.want(http.StatusCreated, http.MethodPut, api+"/uploads/"+token, stl)
	anon.want(http.StatusNotFound, http.MethodPut, api+"/uploads/"+token, stl)
	// A link made for someone who lost access is refused.
	asVic := identity.WithContext(ctx, &identity.Identity{Subject: userID(t, s, "vic"), Roles: []string{"viewer"}})
	token, _, err = s.Tickets.Issue(asVic, id, "part.stl", "vic")
	if err != nil {
		t.Fatal(err)
	}
	anon.want(http.StatusForbidden, http.MethodPut, api+"/uploads/"+token, stl)

	// The owner deletes it.
	bob.want(http.StatusNoContent, http.MethodDelete, proj, nil)
	bob.want(http.StatusNotFound, http.MethodGet, proj, nil)
}

func TestServerWebsocketAccess(t *testing.T) {
	_, ts := testServer(t)
	api := "/api/v1"
	root := newClient(t, ts)
	root.want(http.StatusOK, http.MethodPost, "/login/register/local", map[string]any{"username": "root", "password": "longenough", "password_confirm": "longenough"})
	root.want(http.StatusCreated, http.MethodPost, "/api/admin/users", map[string]any{"username": "eve", "password": "longenough", "roles": []string{"editor"}})
	eve := newClient(t, ts)
	eve.want(http.StatusOK, http.MethodPost, "/login/pass/local", map[string]any{"username": "eve", "password": "longenough"})

	mine := root.want(http.StatusCreated, http.MethodPost, api+"/projects", map[string]any{"name": "a"})["id"].(string)
	other := root.want(http.StatusCreated, http.MethodPost, api+"/projects", map[string]any{"name": "b"})["id"].(string)
	otherMain := root.want(http.StatusOK, http.MethodGet, api+"/projects/"+other, nil)["main_branch"].(string)

	dial := func(c *client, path string) (*websocket.Conn, *http.Response, error) {
		u := strings.Replace(c.base, "http", "ws", 1) + path
		return websocket.Dial(context.Background(), u, &websocket.DialOptions{HTTPClient: c.http, HTTPHeader: http.Header{"Origin": {c.base}}})
	}
	// A stranger cannot open the project's stream.
	if _, resp, err := dial(eve, api+"/projects/"+mine+"/ws"); err == nil || resp == nil || resp.StatusCode != http.StatusNotFound {
		t.Fatalf("stranger websocket: %v %v", resp, err)
	}
	// The owner opens it and gets the hello frame.
	conn, _, err := dial(root, api+"/projects/"+mine+"/ws")
	if err != nil {
		t.Fatal(err)
	}
	_, frame, err := conn.Read(context.Background())
	if err != nil || !strings.Contains(string(frame), `"hello"`) {
		t.Fatalf("hello: %s %v", frame, err)
	}
	_ = conn.Close(websocket.StatusNormalClosure, "")
	// Another project's branch is refused on this project's stream.
	conn, _, err = dial(root, api+"/projects/"+mine+"/ws?branch="+otherMain)
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := conn.Read(context.Background()); websocket.CloseStatus(err) != websocket.StatusPolicyViolation {
		t.Fatalf("foreign branch: %v", err)
	}
}

func userID(t *testing.T, s *Server, name string) string {
	t.Helper()
	u, err := s.guard.kit.Users.Store().GetUserByUsername(context.Background(), name)
	if err != nil {
		t.Fatal(err)
	}

	return u.ID
}
