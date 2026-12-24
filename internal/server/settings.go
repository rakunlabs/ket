package server

import (
	"net/http"

	"github.com/rakunlabs/ada"

	"github.com/rakunlabs/ket/internal/settings"
)

func (s *Server) roleNames() []string {
	roles := s.guard.kit.Users.Roles()
	out := make([]string, 0, len(roles))
	for _, r := range roles {
		out = append(out, r.Name)
	}

	return out
}

// getSettings returns the admin settings and the roles to choose from.
func (s *Server) getSettings(c *ada.Context) error {
	return c.SendJSON(map[string]any{"settings": s.Settings.Get(), "roles": s.guard.kit.Users.Roles()})
}

func (s *Server) putSettings(c *ada.Context) error {
	var in settings.Settings
	if err := bind(c, &in); err != nil {
		return err
	}
	saved, err := s.Settings.Update(c.Request.Context(), in, s.roleNames(), author(c.Request))
	if err != nil {
		return ada.WrapHTTPError(http.StatusBadRequest, err)
	}

	return c.SendJSON(map[string]any{"settings": saved})
}
