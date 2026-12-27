package mcpserver

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/rakunlabs/ket/internal/parts"
	"github.com/rakunlabs/ket/internal/store"
)

func (t *Tools) uploadDescription() string {
	return "Upload a model file (STL, 3MF, STEP, GLB, OBJ, PLY) a 2D drawing (SVG, DXF) or a .zip of Gerber files to the project, as the Import model button in Ket does, and get the url to give import, or a drawing's url to give an extrude profile { kind: \"svg\" | \"dxf\", url } (for a 3MF also its objects: import url#<id>), or a Gerber zip's url to give compare_fab, verify_fab or render_fab. " +
		"For a file of any size: call with name only; the answer has an upload link and a curl command that sends the file over plain HTTP (PUT, once, within " + parts.UploadTTL.String() + "), and its response has the url and objects. " +
		"For a small file you can pass data_base64 with the content instead. Without a shell or HTTP client, ask the user to upload with the Import model button."
}

// uploadAsset stores a small file from its content, or opens an upload link for one file.
func (t *Tools) uploadAsset(ctx context.Context, p *store.Project, args json.RawMessage) (Result, error) {
	var in struct {
		Name       string `json:"name"`
		DataBase64 string `json:"data_base64"`
	}
	if err := decodeArgs(args, &in); err != nil {
		return Result{}, err
	}
	name, err := parts.CleanUploadName(in.Name)
	if err != nil {
		return Result{}, err
	}

	if in.DataBase64 == "" {
		if t.tickets == nil || t.baseURL == nil {
			return Result{}, errors.New("upload links are not available here; send data_base64, or ask the user to upload with the Import model button")
		}
		token, tk, err := t.tickets.Issue(ctx, p.ID, name, t.subject(ctx))
		if err != nil {
			return Result{}, err
		}
		link := t.baseURL(ctx) + "/api/v1/uploads/" + token
		return jsonResult(map[string]any{
			"upload_url": link,
			"method":     "PUT",
			"expires":    tk.Expires.UTC().Format(time.RFC3339),
			"max_bytes":  parts.MaxUpload,
			"curl":       "curl -sS --fail-with-body -T " + shellQuote("<path to "+name+">") + " " + shellQuote(link),
			"note":       "Send the file's bytes as the request body, once. The JSON response has the url for import (and a 3MF's objects); list_assets shows it too.",
		})
	}

	if base64.StdEncoding.DecodedLen(len(in.DataBase64)) > parts.MaxUpload+2 {
		return Result{}, fmt.Errorf("data_base64 is larger than %d MB; call upload_asset with name only and send the file to the upload link", parts.MaxUpload>>20)
	}
	data, err := base64.StdEncoding.DecodeString(strings.TrimSpace(in.DataBase64))
	if err != nil {
		return Result{}, fmt.Errorf("data_base64 is not valid base64: %v", err)
	}
	out, err := parts.StoreUpload(ctx, t.store, p.ID, name, data, t.subject(ctx))
	if err != nil {
		return Result{}, err
	}

	return jsonResult(out)
}

func shellQuote(s string) string {
	return "'" + strings.ReplaceAll(s, "'", `'\''`) + "'"
}

func (t *Tools) listAssets(ctx context.Context, p *store.Project) (Result, error) {
	list, err := t.store.Uploads(ctx, p.ID)
	if err != nil {
		return Result{}, err
	}
	if len(list) == 0 {
		return Result{Text: "No files are uploaded to this project. Upload one with upload_asset, or the user uploads with the Import model button in Ket; import can also take https URLs of open model libraries."}, nil
	}
	out := make([]map[string]any, 0, len(list))
	for i := range list {
		out = append(out, parts.UploadView(&list[i]))
	}

	return jsonResult(out)
}
