package users

import (
	"crypto/rand"
	"encoding/hex"
	"fmt"
	"slices"
	"strings"
	"unicode"

	"github.com/rakunlabs/ada/middleware/auth/password"
)

func (s *Service) hash(pass string) (string, error) {
	if len([]rune(pass)) < s.cfg.MinPasswordLength {
		return "", fmt.Errorf("%w: password must be at least %d characters", ErrInvalid, s.cfg.MinPasswordLength)
	}
	if len(pass) > password.MaxLength {
		return "", fmt.Errorf("%w: password is too long", ErrInvalid)
	}

	h, err := s.cfg.Hasher.Hash(pass)
	if err != nil {
		return "", fmt.Errorf("users: hash password: %w", err)
	}

	return h, nil
}

func (s *Service) validUsername(raw string) (string, error) {
	name := strings.TrimSpace(raw)

	if l := len([]rune(name)); l < 2 || l > 64 {
		return "", fmt.Errorf("%w: username must be 2 to 64 characters", ErrInvalid)
	}

	for _, c := range name {
		if !unicode.IsLetter(c) && !unicode.IsDigit(c) && !strings.ContainsRune("._-@+", c) {
			return "", fmt.Errorf("%w: username may contain letters, digits and . _ - @ +", ErrInvalid)
		}
	}

	return name, nil
}

func (s *Service) validRoles(roles []string) ([]string, error) {
	out := make([]string, 0, len(roles))

	for _, r := range roles {
		if _, ok := s.roles[r]; !ok {
			return nil, fmt.Errorf("%w: unknown role %q", ErrInvalid, r)
		}
		if !slices.Contains(out, r) {
			out = append(out, r)
		}
	}

	return out, nil
}

func validEmail(email string) error {
	email = strings.TrimSpace(email)
	if email == "" {
		return nil
	}

	at := strings.LastIndexByte(email, '@')
	if at < 1 || at == len(email)-1 || strings.ContainsAny(email, " \t\r\n<>") || len(email) > 254 {
		return fmt.Errorf("%w: invalid email", ErrInvalid)
	}

	return nil
}

func newID() string {
	b := make([]byte, 12)
	if _, err := rand.Read(b); err != nil {
		panic(fmt.Errorf("users: random: %w", err))
	}

	return hex.EncodeToString(b)
}

func firstNonEmpty(v ...string) string {
	for _, s := range v {
		if s != "" {
			return s
		}
	}

	return ""
}
