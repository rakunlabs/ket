package server

import (
	"bytes"
	"compress/gzip"
	"errors"
	"io"
	"net/http"
	"strconv"

	"github.com/rakunlabs/ada"

	"github.com/rakunlabs/ket/internal/access"
	"github.com/rakunlabs/ket/internal/store"
)

// maxPage bounds a published viewer page.
const maxPage = 200 << 20

// sharePolicy isolates a published page: it was made in a browser, so it is
// not trusted with this origin. The sandbox gives it an origin of its own
// (no session, no API) and it may not load or send anything. WebAssembly is
// the physics engine of pages with a control panel, inlined like the rest.
const sharePolicy = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline'; img-src data: blob:; font-src data:"

// publishLink stores the viewer page sent as the body and answers its link.
func (s *Server) publishLink(c *ada.Context) error {
	ctx := c.Request.Context()
	p, err := s.access.Project(ctx, c.Request.PathValue("id"), access.Editor)
	if err != nil {
		return httpErr(err)
	}
	var page bytes.Buffer
	zw := gzip.NewWriter(&page)
	n, err := io.Copy(zw, http.MaxBytesReader(c.Response, c.Request.Body, maxPage))
	if err != nil {
		if errors.As(err, new(*http.MaxBytesError)) {
			return ada.NewHTTPError(http.StatusRequestEntityTooLarge, "the page is larger than "+strconv.Itoa(maxPage>>20)+" MB; make heavy imported meshes lighter (decimate)")
		}
		return ada.WrapHTTPError(http.StatusBadRequest, err)
	}
	if n == 0 {
		return ada.NewHTTPError(http.StatusBadRequest, "send the page's HTML as the request body")
	}
	if err := zw.Close(); err != nil {
		return err
	}
	revision, _ := strconv.ParseInt(c.Request.URL.Query().Get("revision"), 10, 64)
	l, err := s.Store.SaveLink(ctx, p.ID, page.Bytes(), revision, s.access.Subject(ctx))
	if err != nil {
		return httpErr(err)
	}

	return c.SendJSON(l)
}

func (s *Server) getLink(c *ada.Context) error {
	ctx := c.Request.Context()
	p, err := s.access.Project(ctx, c.Request.PathValue("id"), access.Viewer)
	if err != nil {
		return httpErr(err)
	}
	l, err := s.Store.ProjectLink(ctx, p.ID)
	if errors.Is(err, store.ErrNotFound) {
		return c.SendJSON(nil)
	}
	if err != nil {
		return err
	}

	return c.SendJSON(l)
}

func (s *Server) deleteLink(c *ada.Context) error {
	ctx := c.Request.Context()
	p, err := s.access.Project(ctx, c.Request.PathValue("id"), access.Editor)
	if err != nil {
		return httpErr(err)
	}
	if err := s.Store.DeleteLink(ctx, p.ID); err != nil {
		return httpErr(err)
	}

	return c.SendNoContent()
}

// sharedPage serves a published page to anyone with its token.
func (s *Server) sharedPage(c *ada.Context) error {
	page, err := s.Store.LinkPage(c.Request.Context(), c.Request.PathValue("token"))
	if errors.Is(err, store.ErrNotFound) {
		return ada.NewHTTPError(http.StatusNotFound, "this link does not exist or was ended")
	}
	if err != nil {
		return err
	}
	zr, err := gzip.NewReader(bytes.NewReader(page))
	if err != nil {
		return err
	}
	h := c.Response.Header()
	h.Set("Content-Type", "text/html; charset=utf-8")
	h.Set("Content-Security-Policy", sharePolicy)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Referrer-Policy", "no-referrer")
	h.Set("X-Robots-Tag", "noindex")
	h.Set("Cache-Control", "no-cache")
	_, err = io.Copy(c.Response, zr)

	return err
}
