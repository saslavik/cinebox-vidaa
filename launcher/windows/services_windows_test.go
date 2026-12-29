// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"
	"time"
)

func TestStartAndStopOnlyOwnedProcess(t *testing.T) {
	if _, err := exec.LookPath("node.exe"); err != nil {
		t.Fatalf("Windows smoke test requires Node.js on PATH: %v", err)
	}
	root := t.TempDir()
	if err := os.Mkdir(filepath.Join(root, ".cinebox"), 0700); err != nil {
		t.Fatal(err)
	}
	projectServer := `require('node:http').createServer((req, res) => res.end(JSON.stringify({ admin: true, tmdb: false, indexer: 'none', torr: false }))).listen(process.env.PORT, '0.0.0.0');`
	if err := os.WriteFile(filepath.Join(root, "server.js"), []byte(projectServer), 0600); err != nil {
		t.Fatal(err)
	}
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	port := listener.Addr().(*net.TCPAddr).Port
	listener.Close()
	l := &launcher{root: root, data: filepath.Join(root, ".cinebox"), client: localClient()}
	owned := &service{kind: cinebox, port: port}
	defer owned.stop()
	owned.start(context.Background(), l, func(string) {})
	if !owned.owned() {
		t.Fatal(owned.problem)
	}
	ready := false
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); {
		if _, ready = owned.check(l); ready {
			break
		}
		time.Sleep(25 * time.Millisecond)
	}
	if !ready || !owned.stop() || portOpen(port) {
		t.Fatal("launcher did not bring its Node process up and down")
	}

	external := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		writer.Write([]byte(`{"admin":true,"tmdb":false,"indexer":"none","torr":false}`))
	}))
	defer external.Close()
	existing := &service{kind: cinebox, port: external.Listener.Addr().(*net.TCPAddr).Port}
	existing.start(context.Background(), l, func(string) {})
	if existing.owned() || !existing.stop() || !portOpen(existing.port) {
		t.Fatal("launcher must leave an existing process alone")
	}
}
