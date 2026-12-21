package mcpserver

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/rakunlabs/ada/middleware/auth/identity"

	"github.com/rakunlabs/ket/internal/access"
	"github.com/rakunlabs/ket/internal/auth/users"
	"github.com/rakunlabs/ket/internal/config"
	"github.com/rakunlabs/ket/internal/hub"
	"github.com/rakunlabs/ket/internal/store"
)

// A project name resolves among the caller's projects: a newer project of
// someone else with the same name must not hide one's own.
func TestFindProjectByNameIsPerUser(t *testing.T) {
	dsn := os.Getenv("KET_TEST_DSN")
	if dsn == "" {
		t.Skip("KET_TEST_DSN not set")
	}
	ctx := context.Background()
	st, err := store.New(ctx, config.Store{Postgres: config.Postgres{DSN: dsn, MaxOpenConns: 4, Migrate: true}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(st.Close)
	svc, err := users.New(users.Config{Roles: config.DefaultRoles, DefaultRoles: []string{"editor"}}, users.NewMemoryStore())
	if err != nil {
		t.Fatal(err)
	}

	name := "same-name-" + time.Now().Format("150405.000000")
	mine, _ := st.CreateProject(ctx, name, "", "u-alice")
	time.Sleep(10 * time.Millisecond)
	theirs, _ := st.CreateProject(ctx, name, "", "u-bob")
	t.Cleanup(func() { _ = st.DeleteProject(ctx, mine.ID); _ = st.DeleteProject(ctx, theirs.ID) })

	tools := NewTools(nil, nil, st)
	tools.SetAccess(access.New(st, svc))
	alice := identity.WithContext(ctx, &identity.Identity{Subject: "u-alice", Roles: []string{"editor"}})

	p, err := tools.findProject(alice, name)
	if err != nil || p.ID != mine.ID {
		t.Fatalf("by name: %v %v, want alice's project", p, err)
	}
	if p, err = tools.findProject(alice, mine.ID); err != nil || p.ID != mine.ID {
		t.Fatalf("by id: %v %v", p, err)
	}
	eve := identity.WithContext(ctx, &identity.Identity{Subject: "u-eve", Roles: []string{"editor"}})
	if _, err := tools.findProject(eve, name); !errors.Is(err, store.ErrNotFound) {
		t.Fatalf("stranger: err = %v, want not found", err)
	}
}

// Without a project argument and with nothing open (Ket shows its project
// list), the agent is asked to pick one and shown what it can open; once it
// names one (or opens it), later calls stay on that project.
func TestProjectWithoutBrowserAsksAgentToPick(t *testing.T) {
	dsn := os.Getenv("KET_TEST_DSN")
	if dsn == "" {
		t.Skip("KET_TEST_DSN not set")
	}
	ctx := context.Background()
	st, err := store.New(ctx, config.Store{Postgres: config.Postgres{DSN: dsn, MaxOpenConns: 4, Migrate: true}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(st.Close)
	svc, err := users.New(users.Config{Roles: config.DefaultRoles, DefaultRoles: []string{"editor"}}, users.NewMemoryStore())
	if err != nil {
		t.Fatal(err)
	}

	user := "u-pick-" + time.Now().Format("150405.000000")
	gear, _ := st.CreateProject(ctx, "gearbox", "", user)
	t.Cleanup(func() { _ = st.DeleteProject(ctx, gear.ID) })

	tools := NewTools(nil, hub.New(st, config.Hub{}), st)
	tools.SetAccess(access.New(st, svc))
	me := identity.WithContext(ctx, &identity.Identity{Subject: user, Roles: []string{"editor"}})
	call := Call{Author: "mcp:s1@" + user}

	_, err = tools.project(me, map[string]json.RawMessage{}, call)
	if err == nil || !strings.Contains(err.Error(), "open_project") || !strings.Contains(err.Error(), `"gearbox"`) {
		t.Fatalf("the agent must be asked to pick, with the projects it can open: %v", err)
	}
	named, _ := json.Marshal("gearbox")
	if p, err := tools.project(me, map[string]json.RawMessage{projectProp: named}, call); err != nil || p.ID != gear.ID {
		t.Fatalf("named: %v %v", p, err)
	}
	if p, err := tools.project(me, map[string]json.RawMessage{}, call); err != nil || p.ID != gear.ID {
		t.Fatalf("the session stays on the project it chose: %v %v", p, err)
	}
}
