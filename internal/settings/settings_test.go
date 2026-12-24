package settings

import (
	"context"
	"os"
	"strings"
	"testing"

	"github.com/rakunlabs/ket/internal/config"
	"github.com/rakunlabs/ket/internal/store"
)

func TestSettings(t *testing.T) {
	dsn := os.Getenv("KET_TEST_DSN")
	if dsn == "" {
		t.Skip("KET_TEST_DSN is not set")
	}
	ctx := context.Background()
	st, err := store.New(ctx, config.Store{Postgres: config.Postgres{DSN: dsn, MaxOpenConns: 4, Migrate: true}})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(st.Close)
	// Fresh table for this test; restore what was there.
	var saved []byte
	_ = st.DB().QueryRow(`SELECT value FROM settings WHERE key = 'settings'`).Scan(&saved)
	_, _ = st.DB().Exec(`DELETE FROM settings WHERE key = 'settings'`)
	t.Cleanup(func() {
		_, _ = st.DB().Exec(`DELETE FROM settings WHERE key = 'settings'`)
		if saved != nil {
			_, _ = st.DB().Exec(`INSERT INTO settings (key, value) VALUES ('settings', $1)`, saved)
		}
	})

	s, err := Load(ctx, st)
	if err != nil {
		t.Fatal(err)
	}
	if s.Get().DefaultRole != "editor" || s.Get().Signup {
		t.Fatalf("defaults: %+v", s.Get())
	}

	var seen Settings
	s.OnChange(func(v Settings) { seen = v })
	next := s.Get()
	next.Signup = true
	next.PublicURL = "https://ket.example.com"
	if _, err := s.Update(ctx, next, []string{"admin", "editor"}, "test"); err != nil {
		t.Fatal(err)
	}
	again, err := Load(ctx, st)
	if err != nil || again.Get() != next || seen != next {
		t.Fatalf("reload: %+v, hook %+v, %v", again.Get(), seen, err)
	}

	// Settings saved by a version with AI providers still load.
	_, _ = st.DB().Exec(`UPDATE settings SET value = '{"signup":true,"default_role":"viewer","providers":[{"name":"oa","api_key":"enc:v1:x"}],"max_steps":40}' WHERE key = 'settings'`)
	if old, err := Load(ctx, st); err != nil || old.Get().DefaultRole != "viewer" || !old.Get().Signup {
		t.Fatalf("older settings: %v", err)
	}

	// Secrets sealed for other packages open again, and are not readable as stored.
	sealed, err := s.Seal("client-secret")
	if err != nil || strings.Contains(sealed, "client-secret") {
		t.Fatalf("seal: %q %v", sealed, err)
	}
	if plain, err := again.Open(sealed); err != nil || plain != "client-secret" {
		t.Fatalf("open: %q %v", plain, err)
	}

	// Validation speaks to the admin.
	bad := s.Get()
	bad.DefaultRole = "boss"
	if _, err := s.Update(ctx, bad, []string{"admin", "editor"}, "test"); err == nil || !strings.Contains(err.Error(), "does not exist") {
		t.Fatalf("role: %v", err)
	}
}
