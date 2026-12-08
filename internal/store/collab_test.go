package store

import (
	"context"
	"encoding/json"
	"errors"
	"testing"
	"time"
)

// Several people and agents on one project: notes, claims, undo of one's
// own changes only, and a proposal accepted onto a newer design.
func TestCollaboration(t *testing.T) {
	st := testStore(t)
	ctx := context.Background()

	p, err := st.CreateProject(ctx, "collab test", "", "")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = st.DeleteProject(ctx, p.ID) })

	// Notes: to everyone or to one, replies, resolve hides the thread.
	n, err := st.AddNote(ctx, p.ID, Note{Author: "mcp:a@ana", Name: "lid-agent", Text: "wall is 2.5 now", Objects: []string{"wall"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.AddNote(ctx, p.ID, Note{Author: "user:bob", Text: "ok", ReplyTo: &n.ID}); err != nil {
		t.Fatal(err)
	}
	other := "00000000-0000-0000-0000-000000000000"
	if _, err := st.AddNote(ctx, p.ID, Note{Author: "user:bob", Text: "x", ReplyTo: &other}); !errors.Is(err, ErrNotFound) {
		t.Fatalf("reply to a missing note: %v", err)
	}
	to, _ := st.AddNote(ctx, p.ID, Note{Author: "user:bob", Text: "route GND first", To: "pcb-agent"})
	if !to.For("mcp:x", "pcb-agent") || to.For("mcp:y", "lid-agent") || !n.For("anyone", "") {
		t.Fatal("For must match the recipient by id or name, and everyone for an unaddressed note")
	}
	list, _ := st.Notes(ctx, p.ID, NoteQuery{})
	if len(list) != 3 || list[0].ID != n.ID || len(list[0].Objects) != 1 {
		t.Fatalf("notes = %+v", list)
	}
	if _, err := st.ResolveNote(ctx, p.ID, n.ID, "user:bob"); err != nil {
		t.Fatal(err)
	}
	if list, _ = st.Notes(ctx, p.ID, NoteQuery{}); len(list) != 1 {
		t.Fatalf("resolving a note must resolve its replies: %d open", len(list))
	}
	if list, _ = st.Notes(ctx, p.ID, NoteQuery{Resolved: true}); len(list) != 3 {
		t.Fatalf("with resolved: %d", len(list))
	}

	// Claims: first one wins, the owner extends, others are refused.
	held, err := st.ClaimObjects(ctx, p.ID, "mcp:a", "lid-agent", "lid", []string{"lid", "wall"}, time.Minute)
	if err != nil || len(held) != 0 {
		t.Fatalf("claim: %v %v", held, err)
	}
	if held, _ = st.ClaimObjects(ctx, p.ID, "mcp:a", "lid-agent", "", []string{"lid"}, time.Minute); len(held) != 0 {
		t.Fatal("the holder may claim again to extend")
	}
	held, _ = st.ClaimObjects(ctx, p.ID, "mcp:b", "pcb-agent", "", []string{"wall", "usb"}, time.Minute)
	if len(held) != 1 || held[0].Object != "wall" || held[0].Name != "lid-agent" {
		t.Fatalf("held = %+v", held)
	}
	if claims, _ := st.Claims(ctx, p.ID); len(claims) != 2 {
		t.Fatalf("a refused claim must claim nothing: %+v", claims)
	}
	if n, _ := st.ReleaseClaims(ctx, p.ID, "mcp:b", nil, false); n != 0 {
		t.Fatal("an agent releases only its own claims")
	}
	if n, _ := st.ReleaseClaims(ctx, p.ID, "", []string{"wall"}, true); n != 1 {
		t.Fatal("a person releases anyone's claim")
	}
	if _, err := st.ClaimObjects(ctx, p.ID, "mcp:b", "", "", []string{"lid"}, -time.Second); err != nil {
		t.Fatal(err)
	}
	// An expired claim is gone.
	_, _ = st.db.ExecContext(ctx, `UPDATE project_claims SET until = now() - interval '1 second' WHERE project_id = $1`, p.ID)
	if claims, _ := st.Claims(ctx, p.ID); len(claims) != 0 {
		t.Fatalf("expired claims listed: %+v", claims)
	}

	// Undo: one's own change only, and only from the head one saw.
	op := json.RawMessage(`{"cmd":"box","args":{}}`)
	_, _ = st.AppendOp(ctx, p.MainBranch, 0, op, "user:ana", "ana's box")
	_, _ = st.AppendOp(ctx, p.MainBranch, 1, op, "mcp:s1@ana", "ana's agent")
	_, _ = st.AppendOp(ctx, p.MainBranch, 2, op, "user:bob", "bob's box")
	owns := func(a string) bool { return a == "mcp:s1@ana" }
	_, err = st.MoveHead(ctx, p.MainBranch, -1, MoveOptions{Author: "user:ana", Owns: owns})
	var ny *NotYoursError
	if !errors.As(err, &ny) || ny.Op.Seq != 3 || ny.Op.Author != "user:bob" || !errors.Is(err, ErrConflict) {
		t.Fatalf("undo of bob's change by ana: %v", err)
	}
	stale := int64(2)
	if _, err := st.MoveHead(ctx, p.MainBranch, -1, MoveOptions{Base: &stale}); !errors.Is(err, ErrConflict) {
		t.Fatalf("undo from a stale head: %v", err)
	}
	if s, err := st.MoveHead(ctx, p.MainBranch, -1, MoveOptions{Author: "user:bob"}); err != nil || s.Head != 2 {
		t.Fatalf("bob undoes his own: %v %v", s, err)
	}
	if s, err := st.MoveHead(ctx, p.MainBranch, -1, MoveOptions{Author: "user:ana", Owns: owns}); err != nil || s.Head != 1 {
		t.Fatalf("ana undoes her agent's: %v %v", s, err)
	}
	if _, err := st.MoveHead(ctx, p.MainBranch, 1, MoveOptions{Author: "user:bob"}); !errors.As(err, &ny) || !ny.Redo {
		t.Fatalf("bob redoing ana's agent's change: %v", err)
	}
	if s, err := st.MoveHead(ctx, p.MainBranch, 2); err != nil || s.Head != 3 {
		t.Fatalf("an unguarded move: %v %v", s, err)
	}
	// Who changed the design and when.
	act, err := st.BranchActivity(ctx, p.MainBranch)
	if err != nil || act.Revision != 3 || act.Last == nil || act.Last.Author != "user:bob" || act.Last.Message != "bob's box" || len(act.Contributors) != 3 {
		t.Fatalf("activity = %+v %v", act, err)
	}
	if act.Contributors[0].Author != "user:bob" || act.Contributors[0].Changes != 1 {
		t.Fatalf("the newest author comes first: %+v", act.Contributors)
	}
	last, _ := st.LastChanges(ctx, []string{p.ID, "00000000-0000-0000-0000-000000000000"})
	if len(last) != 1 || last[p.ID].Seq != 3 {
		t.Fatalf("last changes = %+v", last)
	}
	hist, _ := st.History(ctx, p.MainBranch, "", 0, 2)
	if len(hist) != 2 || hist[0].Seq != 3 || hist[1].Seq != 2 {
		t.Fatalf("history newest first = %+v", hist)
	}
	if hist, _ = st.History(ctx, p.MainBranch, "user:ana", 0, 10); len(hist) != 1 || hist[0].Seq != 1 {
		t.Fatalf("history of ana = %+v", hist)
	}
	if hist, _ = st.History(ctx, p.MainBranch, "", 2, 10); len(hist) != 1 || hist[0].Seq != 1 {
		t.Fatalf("history before 2 = %+v", hist)
	}

	meta, _ := st.OpsMeta(ctx, p.MainBranch, 1, 3)
	if len(meta) != 2 || meta[0].Cmd != "box" || meta[1].Author != "user:bob" {
		t.Fatalf("ops meta = %+v", meta)
	}

	// A proposal made before others changed main goes on top of main.
	b, _ := st.CreateBranch(ctx, p.MainBranch, "agent proposal")
	_, _ = st.AppendOp(ctx, b.ID, 3, json.RawMessage(`{"cmd":"box","args":{"name":"p1"}}`), "mcp:s2", "p1")
	_, _ = st.AppendOp(ctx, b.ID, 4, json.RawMessage(`{"cmd":"box","args":{"name":"p2"}}`), "mcp:s2", "p2")
	_, _ = st.AppendOp(ctx, p.MainBranch, 3, op, "user:bob", "meanwhile")
	if _, err := st.MergeBranch(ctx, b.ID); !errors.Is(err, ErrConflict) {
		t.Fatal("a fast-forward merge must refuse")
	}
	if _, err := st.RebaseBranch(ctx, b.ID, 3, nil); !errors.Is(err, ErrConflict) {
		t.Fatal("a rebase checked against an old main must refuse")
	}
	checked := int64(4)
	if _, err := st.RebaseBranch(ctx, b.ID, 4, &checked); !errors.Is(err, ErrConflict) {
		t.Fatal("a rebase of a proposal that moved since it was checked must refuse")
	}
	checked = 5
	head, err := st.RebaseBranch(ctx, b.ID, 4, &checked)
	if err != nil || head != 6 {
		t.Fatalf("rebase: head %d, %v", head, err)
	}
	main, _ := st.Ops(ctx, p.MainBranch, 0, 6)
	if len(main) != 6 || main[3].Message != "meanwhile" || main[4].Message != "p1" || main[5].Message != "p2" {
		t.Fatalf("main after rebase = %+v", main)
	}
	if _, err := st.GetBranch(ctx, b.ID); !errors.Is(err, ErrNotFound) {
		t.Fatal("a rebased proposal is gone")
	}

	// A proposal undone past its start adds nothing and never moves main back.
	b2, _ := st.CreateBranch(ctx, p.MainBranch, "undone proposal")
	if _, err := st.MoveHead(ctx, b2.ID, -1); err != nil {
		t.Fatal(err)
	}
	if head, err := st.RebaseBranch(ctx, b2.ID, 6, nil); err != nil || head != 6 {
		t.Fatalf("rebase of an undone proposal: head %d, %v (want 6)", head, err)
	}
}
