package server

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"net/http"

	"github.com/rakunlabs/ada"
	"github.com/rakunlabs/ada/handler/folder"
	"github.com/rakunlabs/ada/middleware/auth/authz"
	mencoding "github.com/rakunlabs/ada/middleware/encoding"
	mlog "github.com/rakunlabs/ada/middleware/log"
	mrecover "github.com/rakunlabs/ada/middleware/recover"
	mrequestid "github.com/rakunlabs/ada/middleware/requestid"
	mserver "github.com/rakunlabs/ada/middleware/server"
	abind "github.com/rakunlabs/ada/utils/bind"

	"github.com/rakunlabs/ket/internal/access"
	"github.com/rakunlabs/ket/internal/agent"
	"github.com/rakunlabs/ket/internal/auth/users"
	"github.com/rakunlabs/ket/internal/catalog"
	"github.com/rakunlabs/ket/internal/config"
	"github.com/rakunlabs/ket/internal/hub"
	"github.com/rakunlabs/ket/internal/mcpserver"
	"github.com/rakunlabs/ket/internal/parts"
	"github.com/rakunlabs/ket/internal/settings"
	"github.com/rakunlabs/ket/internal/sso"
	"github.com/rakunlabs/ket/internal/store"
	authstore "github.com/rakunlabs/ket/internal/store/auth"
)

const apiPrefix = "/api/v1"

type Deps struct {
	Store   *store.Store
	Hub     *hub.Hub
	Tools   *mcpserver.Tools
	Agent   *agent.Agent
	Catalog *catalog.Catalog
	Parts   *parts.Service
	// Tickets are the open upload links upload_asset handed out.
	Tickets *parts.Tickets
	// Settings are what an administrator edits in the UI.
	Settings *settings.Service
	// UI is nil when only the placeholder was embedded.
	UI fs.FS
}

type Server struct {
	cfg *config.Config
	Deps
	guard guard
	// access checks per-project permissions; without accounts it allows
	// everything.
	access *access.Checker
	// sso signs people in through OAuth2 / OIDC providers.
	sso *sso.Manager
}

func Start(ctx context.Context, cfg *config.Config, deps Deps) error {
	s := &Server{cfg: cfg, Deps: deps}

	srv, closeAuth, err := s.setup(ctx)
	if err != nil {
		return err
	}
	defer closeAuth()

	return srv.StartWithContext(ctx, cfg.Server.Host+":"+cfg.Server.Port)
}

// setup wires accounts, permissions and routes; the caller serves the
// result and calls the returned close when done.
func (s *Server) setup(ctx context.Context) (*ada.Server, func(), error) {
	kit, ast, err := s.setupAuth(ctx)
	if err != nil {
		return nil, nil, err
	}
	s.guard = guard{kit: kit}
	s.access = access.New(s.Store, kit.Users)
	s.Tools.SetAccess(s.access)

	srv, err := s.build(ast)
	if err != nil {
		_ = kit.Close()
		return nil, nil, err
	}

	return srv, func() { _ = kit.Close() }, nil
}

func (s *Server) build(ast *authstore.Store) (*ada.Server, error) {
	srv := ada.New()
	srv.Use(
		mrecover.Middleware(),
		mserver.Middleware(config.ServiceName),
		mrequestid.Middleware(),
		mlog.Middleware(mlog.WithSkipper(func(r *http.Request) bool {
			return r.URL.Path == "/healthz"
		})),
	)

	srv.GET("/healthz", func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte("OK"))
	})

	base := s.cfg.Server.BasePath
	root := srv.Group(base)
	g := s.guard

	// Login page, OAuth server and discovery, /api/account and the user
	// admin API at /api/admin/users.
	g.kit.Mount(srv.Mux)
	mountBrand(root)

	// MCP and the websocket stream; keep them out of the compressing group.
	// MCP needs a token with the mcp scope (OAuth or a personal token).
	mcpHandler := s.Tools.Handler(s.publicURL)
	mcpGuard := append(g.with(permWrite), authz.RequireScope("mcp"))
	root.HandleWildcard("/mcp", mcpHandler, mcpGuard...)
	root.HandleFunc("/mcp", mcpHandler.ServeHTTP, mcpGuard...)
	root.HandleFunc(apiPrefix+"/projects/{id}/ws", s.websocket, g.with(permRead)...)
	root.HandleFunc(apiPrefix+"/app/ws", s.appWebsocket, g.with(permRead)...)
	root.HandleFunc(apiPrefix+"/conversations/{id}/messages", s.chat, g.with(permAI)...)
	// Model uploads are large raw bodies; outside the compressing group.
	root.POST(apiPrefix+"/projects/{id}/uploads", s.uploadAsset, g.with(permWrite)...)
	// Upload links from upload_asset: the one-time token is the permission.
	root.PUT(apiPrefix+"/uploads/{token}", s.putUpload)

	// /info is public: the version and the MCP address.
	root.GET(apiPrefix+"/info", s.info)
	// Testing a provider can take a while; outside the compressing group.
	root.POST(apiPrefix+"/settings/test-provider", s.testProvider, g.with(permSettings)...)

	api := root.Group(apiPrefix, append([]func(http.Handler) http.Handler{mencoding.Middleware()}, g.api()...)...)
	s.routes(api)

	{
		tokens := &tokenAPI{oauth: g.kit.OAuth, store: ast}
		api.GET("/tokens", tokens.list)
		// Only a signed-in browser may mint or revoke tokens, not a token.
		api.POST("/tokens", tokens.create, users.SessionOnly())
		api.DELETE("/tokens/{id}", tokens.remove, users.SessionOnly())
	}

	if err := mountUI(root, base, s.UI); err != nil {
		return nil, err
	}

	return srv, nil
}

func (s *Server) routes(api *ada.Mux) {
	read, write, ai := s.guard.can(permRead), s.guard.can(permWrite), s.guard.can(permAI)

	api.GET("/me", s.me)
	api.GET("/providers", s.providers, s.guard.can(permAI))
	api.GET("/settings", s.getSettings, s.guard.can(permSettings))
	api.PUT("/settings", s.putSettings, s.guard.can(permSettings))
	api.GET("/settings/usage", s.usage, s.guard.can(permSettings))
	api.GET("/me/usage", s.myUsage, ai)
	api.GET("/catalog", s.catalog, read)

	api.GET("/templates", s.listTemplates, read)
	api.GET("/templates/{id}", s.getTemplate, read)
	api.POST("/templates", s.saveTemplate, s.guard.can(permSettings))
	api.DELETE("/templates/{id}", s.deleteTemplate, s.guard.can(permSettings))

	api.GET("/projects", s.listProjects, read)
	api.POST("/projects", s.createProject, write)
	api.GET("/projects/{id}", s.getProject, read)
	api.PATCH("/projects/{id}", s.updateProject, write)
	api.DELETE("/projects/{id}", s.deleteProject, write)
	api.GET("/projects/{id}/ops", s.listOps, read)

	api.GET("/projects/{id}/members", s.listMembers, read)
	api.PUT("/projects/{id}/members/{user}", s.setMember, write)
	// Read is enough to leave a project shared with you; removing others needs the owner.
	api.DELETE("/projects/{id}/members/{user}", s.removeMember, read)
	api.GET("/users", s.listUsers, read)
	api.PUT("/projects/{id}/groups/{group}", s.setProjectGroup, write)
	api.DELETE("/projects/{id}/groups/{group}", s.removeProjectGroup, write)
	api.GET("/groups", s.listGroups, read)

	// Administration: groups, SSO providers, a user's groups and links.
	usersRead, usersWrite := s.guard.can(users.PermUsersRead), s.guard.can(users.PermUsersWrite)
	api.POST("/groups", s.saveGroup, usersWrite)
	api.PUT("/groups/{id}", s.saveGroup, usersWrite)
	api.DELETE("/groups/{id}", s.deleteGroup, usersWrite)
	api.GET("/admin/users/{user}/access", s.userAccess, usersRead)
	api.PUT("/admin/users/{user}/groups", s.setUserGroups, usersWrite)
	api.POST("/admin/users/{user}/unlink", s.unlinkIdentity, usersWrite)
	api.GET("/settings/sso", s.listSSO, s.guard.can(permSettings))
	api.POST("/settings/sso", s.saveSSO, s.guard.can(permSettings))
	api.PUT("/settings/sso/{name}", s.saveSSO, s.guard.can(permSettings))
	api.DELETE("/settings/sso/{name}", s.deleteSSO, s.guard.can(permSettings))

	api.GET("/projects/{id}/branches", s.listBranches, read)
	api.GET("/branches/{id}", s.branchOps, read)
	api.POST("/branches/{id}/accept", s.acceptBranch, write)
	api.POST("/branches/{id}/reject", s.rejectBranch, write)
	api.POST("/branches/{id}/rebase", s.rebaseBranch, write)

	api.GET("/projects/{id}/activity", s.activity, read)
	api.GET("/projects/{id}/notes", s.listNotes, read)
	api.POST("/projects/{id}/notes", s.addNote, write)
	api.POST("/projects/{id}/notes/{note}/resolve", s.resolveNote, write)
	api.DELETE("/projects/{id}/claims/{object}", s.releaseClaim, write)

	api.GET("/projects/{id}/conversations", s.listConversations, ai)
	api.POST("/projects/{id}/conversations", s.createConversation, ai)
	api.GET("/conversations/{id}", s.getConversation, ai)
	api.DELETE("/conversations/{id}", s.deleteConversation, ai)
	api.POST("/conversations/{id}/stop", s.stopConversation, ai)

	api.GET("/parts/search", s.searchParts, read)
	api.GET("/parts/{lcsc}", s.getPart, read)
	api.GET("/models/{uuid}", s.getModel, read)
	api.GET("/ldraw/{part}", s.getLDraw, read)
	api.GET("/assets", s.getAsset, read)
	api.GET("/projects/{id}/uploads", s.listUploads, read)
	api.DELETE("/projects/{id}/uploads/{upload}", s.deleteUpload, write)
	api.POST("/parts/offers", s.offers, read)

	api.HandleFuncWildcard("/", func(c *ada.Context) error {
		return ada.NewHTTPError(http.StatusNotFound, "not found")
	})
}

// viteAsset matches Vite's content-hashed asset names, which never change
// under the same name.
const viteAsset = `-[\w-]{8}\.(js|css|woff2?|wasm)$`

func mountUI(root *ada.Mux, base string, ui fs.FS) error {
	if ui == nil {
		slog.Warn("the UI is not built into this binary: run `make build-ui`; only the API is served")
		return nil
	}

	f, err := folder.New(&folder.Config{
		Index:      true,
		SPA:        true,
		PrefixPath: base,
		// embed.FS has no modtime, so only a content hash can validate.
		ETag: folder.ETagStrong,
		CacheRegex: []*folder.RegexCacheStore{
			{Regex: viteAsset, CacheControl: "public, max-age=31536000, immutable"},
			{Regex: `.*`, CacheControl: "no-cache"},
		},
	})
	if err != nil {
		return fmt.Errorf("ui handler; %w", err)
	}

	f.SetFs(http.FS(ui))

	if base != "" {
		root.HandleFunc("", func(w http.ResponseWriter, r *http.Request) {
			http.Redirect(w, r, base+"/", http.StatusMovedPermanently)
		})
	}

	root.HandleWildcard("/", mencoding.Middleware()(f))

	return nil
}

func bytesReader(b []byte) *bytes.Reader { return bytes.NewReader(b) }

// maxJSONBody caps JSON request bodies of the API (ada's Bind has no limit
// by default). Larger uploads have their own routes and limits.
const maxJSONBody = 1 << 20

// bind decodes a JSON request body of at most maxJSONBody bytes. The error
// is an HTTP error ready to return: 413 for a larger body, 400 otherwise.
func bind(c *ada.Context, v any) error {
	err := c.Bind(v, abind.WithBodyLimit(maxJSONBody))
	switch {
	case err == nil:
		return nil
	case errors.Is(err, abind.ErrBodyTooLarge):
		return ada.NewHTTPError(http.StatusRequestEntityTooLarge, fmt.Sprintf("request body exceeds limit of %d bytes", maxJSONBody))
	default:
		return ada.WrapHTTPError(http.StatusBadRequest, err)
	}
}

// httpErr maps store errors to HTTP statuses.
func httpErr(err error) error {
	switch {
	case errors.Is(err, store.ErrNotFound):
		return ada.WrapHTTPError(http.StatusNotFound, err)
	case errors.Is(err, store.ErrConflict):
		return ada.WrapHTTPError(http.StatusConflict, err)
	case errors.Is(err, access.ErrDenied):
		return ada.WrapHTTPError(http.StatusForbidden, err)
	default:
		return err
	}
}
