// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
)

func packageZIP(t *testing.T, name string) []byte {
	t.Helper()
	var buffer bytes.Buffer
	archive := zip.NewWriter(&buffer)
	entry, err := archive.Create(name)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := entry.Write([]byte("test executable")); err != nil {
		t.Fatal(err)
	}
	if err := archive.Close(); err != nil {
		t.Fatal(err)
	}
	return buffer.Bytes()
}

func TestProvisionVerifiesAndReusesPackage(t *testing.T) {
	archive := packageZIP(t, "demo/bin.exe")
	var requests atomic.Int32
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) {
		requests.Add(1)
		writer.Write(archive)
	}))
	defer server.Close()
	data := t.TempDir()
	pkg := downloadPackage{"Demo", "v1", server.URL, fmt.Sprintf("%x", sha256.Sum256(archive)), "demo/bin.exe", true}
	for i := 0; i < 2; i++ {
		executable, err := provision(context.Background(), server.Client(), data, pkg, func(string) {})
		if err != nil || !regularFile(executable) {
			t.Fatalf("provisioning attempt %d: %v", i, err)
		}
	}
	if requests.Load() != 1 {
		t.Fatal("installed runtime was downloaded again")
	}
}

func TestProvisionLeavesNoInstallationAfterFailure(t *testing.T) {
	for _, test := range []struct{ name, entry string }{
		{"checksum", "demo/bin.exe"},
		{"ZIP traversal", "../outside.exe"},
		{"cancelled", "demo/bin.exe"},
	} {
		t.Run(test.name, func(t *testing.T) {
			archive := packageZIP(t, test.entry)
			server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, _ *http.Request) { writer.Write(archive) }))
			defer server.Close()
			data := t.TempDir()
			pkg := downloadPackage{"Demo", "v1", server.URL, fmt.Sprintf("%x", sha256.Sum256(archive)), "demo/bin.exe", true}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			if test.name == "checksum" {
				pkg.checksum = "different"
			} else if test.name == "cancelled" {
				cancel()
			}
			if _, err := provision(ctx, server.Client(), data, pkg, func(string) {}); err == nil {
				t.Fatal("failed package was installed")
			}
			directory := filepath.Join(data, "runtime", "Demo")
			entries, err := os.ReadDir(directory)
			if err != nil || len(entries) != 0 {
				t.Fatalf("incomplete installation left behind: %v, %v", entries, err)
			}
		})
	}
}
