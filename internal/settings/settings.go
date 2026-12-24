// Package settings holds what an administrator configures in the UI:
// sign-up and the public URL. Values live in the settings table; secrets
// kept for other packages (SSO client secrets) are encrypted with a key
// generated on first start. The config file keeps only infrastructure
// (database, address, base path).
package settings

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"encoding/base64"
	"errors"
	"fmt"
	"strings"
	"sync"

	"github.com/rakunlabs/ket/internal/store"
)

// Settings is everything the admin page edits.
type Settings struct {
	// PublicURL is how users and MCP clients reach Ket; empty derives it
	// from requests.
	PublicURL string `json:"public_url"`
	// Signup lets anyone create an account on the login page.
	Signup bool `json:"signup"`
	// DefaultRole is given to new accounts.
	DefaultRole string `json:"default_role"`
}

const (
	keySettings = "settings"
	keySecrets  = "secrets"
)

// Secrets are generated once and kept in the database.
type Secrets struct {
	// SessionKey signs session cookies.
	SessionKey string `json:"session_key"`
	// CipherKey encrypts sessions at rest (ada) and secret settings (here).
	CipherKey string `json:"cipher_key"`
}

func (s *Settings) normalize() {
	if s.DefaultRole == "" {
		s.DefaultRole = "editor"
	}
}

// Validate reports the first problem an admin has to fix, in words.
func (s *Settings) Validate(roles []string) error {
	if s.PublicURL != "" && !strings.HasPrefix(s.PublicURL, "http://") && !strings.HasPrefix(s.PublicURL, "https://") {
		return errors.New("public URL must start with http:// or https://")
	}
	if len(roles) > 0 {
		ok := false
		for _, r := range roles {
			ok = ok || r == s.DefaultRole
		}
		if !ok {
			return fmt.Errorf("default role %q does not exist; roles are %s", s.DefaultRole, strings.Join(roles, ", "))
		}
	}

	return nil
}

// Service caches the settings and saves changes.
type Service struct {
	store   *store.Store
	secrets Secrets
	aead    cipher.AEAD

	mu  sync.RWMutex
	cur Settings

	// onChange hooks run after a save (e.g. the users service picks up
	// the sign-up switch).
	onChange []func(Settings)
}

// Load reads the settings, creating the secrets on first start.
func Load(ctx context.Context, st *store.Store) (*Service, error) {
	gen := Secrets{SessionKey: random(32), CipherKey: random(32)}
	if err := st.SettingOnce(ctx, keySecrets, &gen); err != nil {
		return nil, err
	}
	key, err := base64.RawURLEncoding.DecodeString(gen.CipherKey)
	if err != nil || len(key) != 32 {
		return nil, errors.New("settings: stored cipher key is damaged")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	aead, err := cipher.NewGCM(block)
	if err != nil {
		return nil, err
	}
	s := &Service{store: st, secrets: gen, aead: aead}

	var cur Settings
	switch err := st.Setting(ctx, keySettings, &cur); {
	case errors.Is(err, store.ErrNotFound):
		cur.normalize()
		if err := s.save(ctx, cur, "system"); err != nil {
			return nil, err
		}
	case err != nil:
		return nil, err
	}
	cur.normalize()
	s.cur = cur

	return s, nil
}

func random(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}

	return base64.RawURLEncoding.EncodeToString(b)
}

// Secrets are the generated keys (session signing, encryption).
func (s *Service) Secrets() Secrets { return s.secrets }

// SessionKey is the raw cookie signing key.
func (s *Service) SessionKey() []byte {
	k, _ := base64.RawURLEncoding.DecodeString(s.secrets.SessionKey)

	return k
}

// Get returns the current settings.
func (s *Service) Get() Settings {
	s.mu.RLock()
	defer s.mu.RUnlock()

	return s.cur
}

// OnChange registers a hook run after every save.
func (s *Service) OnChange(fn func(Settings)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.onChange = append(s.onChange, fn)
}

// Update validates and saves next.
func (s *Service) Update(ctx context.Context, next Settings, roles []string, by string) (Settings, error) {
	next.normalize()
	if err := next.Validate(roles); err != nil {
		return Settings{}, err
	}
	if err := s.save(ctx, next, by); err != nil {
		return Settings{}, err
	}

	s.mu.Lock()
	s.cur = next
	hooks := append([]func(Settings){}, s.onChange...)
	s.mu.Unlock()
	for _, h := range hooks {
		h(next)
	}

	return next, nil
}

func (s *Service) save(ctx context.Context, v Settings, by string) error {
	return s.store.SetSetting(ctx, keySettings, v, by)
}

const sealedPrefix = "enc:v1:"

func (s *Service) seal(plain string) (string, error) {
	nonce := make([]byte, s.aead.NonceSize())
	if _, err := rand.Read(nonce); err != nil {
		return "", err
	}

	return sealedPrefix + base64.RawStdEncoding.EncodeToString(s.aead.Seal(nonce, nonce, []byte(plain), []byte("ket-settings"))), nil
}

func (s *Service) open(sealed string) (string, error) {
	if !strings.HasPrefix(sealed, sealedPrefix) {
		return "", errors.New("not sealed")
	}
	raw, err := base64.RawStdEncoding.DecodeString(strings.TrimPrefix(sealed, sealedPrefix))
	if err != nil || len(raw) < s.aead.NonceSize() {
		return "", errors.New("damaged")
	}
	plain, err := s.aead.Open(nil, raw[:s.aead.NonceSize()], raw[s.aead.NonceSize():], []byte("ket-settings"))
	if err != nil {
		return "", err
	}

	return string(plain), nil
}

// Seal encrypts a secret for storage (SSO client secrets).
func (s *Service) Seal(plain string) (string, error) {
	if plain == "" {
		return "", nil
	}

	return s.seal(plain)
}

// Open decrypts a value from Seal.
func (s *Service) Open(sealed string) (string, error) {
	if sealed == "" {
		return "", nil
	}

	return s.open(sealed)
}

// Store is the database the settings live in.
func (s *Service) Store() *store.Store { return s.store }

// ForTest is a service over st with fixed settings, that never reads or
// writes the settings row (for tests of packages built on it).
func ForTest(st *store.Store, cur Settings) *Service {
	key := make([]byte, 32)
	block, _ := aes.NewCipher(key)
	aead, _ := cipher.NewGCM(block)
	cur.normalize()

	return &Service{store: st, aead: aead, cur: cur}
}
