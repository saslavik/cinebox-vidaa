// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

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
