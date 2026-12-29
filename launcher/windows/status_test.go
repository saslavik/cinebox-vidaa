// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestTmdbSetupURL(t *testing.T) {
	for _, test := range []struct{ admin, tmdb, prompt bool }{
		{true, false, true},
		{true, true, false},
		{false, false, false},
	} {
		server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
			if request.URL.Path != "/api/settings" {
				http.NotFound(writer, request)
				return
			}
			fmt.Fprintf(writer, `{"admin":%t,"tmdb":%t,"torr":true,"indexer":"jackett"}`, test.admin, test.tmdb)
		}))
		defer server.Close()
		want := ""
		if test.prompt {
			want = server.URL + "/?view=settings"
		}
		if result := tmdbSetupURL(localClient(), server.URL); result != want {
			t.Fatalf("setup URL = %q, want %q", result, want)
		}
	}
}

func TestServiceIdentification(t *testing.T) {
	client := localClient()
	for _, test := range []struct {
		kind         serviceKind
		path, body   string
		responseCode int
		ready, auth  bool
	}{
		{cinebox, "/api/settings", `{"admin":true,"tmdb":false,"indexer":"none","torr":false}`, 200, true, false},
		{cinebox, "/api/settings", `{}`, 200, false, false},
		{jackett, "/UI/Dashboard", `<title>Jackett</title>`, 200, true, false},
		{jackett, "/UI/Dashboard", `<title>Other server</title>`, 200, false, false},
		{torr, "/echo", "MatriX.152", 200, true, false},
		{torr, "/echo", "Unauthorized", 401, false, true},
	} {
		t.Run(string(test.kind)+"/"+test.body, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
				if request.URL.Path != test.path {
					http.NotFound(writer, request)
					return
				}
				writer.WriteHeader(test.responseCode)
				writer.Write([]byte(test.body))
			}))
			defer server.Close()
			ready, auth := probe(client, test.kind, server.URL, login{})
			if ready != test.ready || auth != test.auth {
				t.Fatalf("probe = (%t, %t), want (%t, %t)", ready, auth, test.ready, test.auth)
			}
		})
	}
}

func TestJackettCookieRedirects(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		var destination string
		switch request.URL.Path {
		case "/UI/Dashboard":
			if _, err := request.Cookie("verified"); err == nil {
				writer.Write([]byte("<title>Jackett</title>"))
				return
			}
			destination = "/UI/Login"
		case "/UI/Login":
			if _, err := request.Cookie("verified"); err == nil {
				destination = "/UI/Dashboard"
			} else {
				destination = "/UI/TestCookie"
			}
		case "/UI/TestCookie":
			http.SetCookie(writer, &http.Cookie{Name: "verified", Value: "true", Path: "/UI/"})
			destination = "/UI/Login"
		}
		http.Redirect(writer, request, destination, http.StatusFound)
	}))
	defer server.Close()
	if ready, _ := probe(localClient(), jackett, server.URL, login{}); !ready {
		t.Fatal("launcher did not recognize the dashboard after the cookie check")
	}
}
