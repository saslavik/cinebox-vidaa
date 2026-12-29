// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"bytes"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"time"
)

type serviceKind string

const (
	cinebox serviceKind = "Cinebox"
	jackett serviceKind = "Jackett"
	torr    serviceKind = "TorrServer"
)

type login struct{ user, password string }

type cineboxSettings struct {
	Admin, TMDB, Torr *bool
	Indexer           string
}

func readCineboxSettings(client *http.Client, base string) (cineboxSettings, bool) {
	var settings cineboxSettings
	response, err := client.Get(base + "/api/settings")
	if err != nil {
		return settings, false
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return settings, false
	}
	err = json.NewDecoder(io.LimitReader(response.Body, 16*1024)).Decode(&settings)
	return settings, err == nil && settings.Admin != nil && settings.TMDB != nil && settings.Torr != nil && settings.Indexer != ""
}

func tmdbSetupURL(client *http.Client, base string) string {
	settings, ok := readCineboxSettings(client, base)
	if ok && *settings.Admin && !*settings.TMDB {
		return base + "/?view=settings"
	}
	return ""
}

func localTorrLogin(dataDirectory string) login {
	var settings struct {
		TorrURL      string
		TorrUser     string
		TorrPassword string
	}
	data, err := os.ReadFile(filepath.Join(dataDirectory, "settings.json"))
	if err == nil && json.Unmarshal(data, &settings) == nil {
		switch strings.TrimSuffix(strings.ToLower(settings.TorrURL), "/") {
		case "http://127.0.0.1:8090", "http://localhost:8090", "http://[::1]:8090":
			return login{settings.TorrUser, settings.TorrPassword}
		}
	}
	return login{}
}

func localClient() *http.Client {
	return &http.Client{
		Transport: &http.Transport{DisableKeepAlives: true},
		Timeout:   900 * time.Millisecond,
		CheckRedirect: func(request *http.Request, previous []*http.Request) error {
			if len(previous) >= 8 || request.URL.Host != previous[0].URL.Host || request.URL.Scheme != "http" {
				return http.ErrUseLastResponse
			}
			return nil
		},
	}
}

func probe(client *http.Client, kind serviceKind, base string, credentials login) (ready, authRequired bool) {
	var path string
	switch kind {
	case cinebox:
		_, ready := readCineboxSettings(client, base)
		return ready, false
	case jackett:
		path = "/UI/Dashboard"
		// Jackett verifies cookies before it shows the dashboard or its login form.
		// Keep these cookies separate from requests to the other local services.
		jackettClient := *client
		jackettClient.Jar, _ = cookiejar.New(nil)
		client = &jackettClient
	case torr:
		path = "/echo"
	}
	request, err := http.NewRequest(http.MethodGet, base+path, nil)
	if err != nil {
		return false, false
	}
	if kind == torr && credentials.user != "" {
		request.SetBasicAuth(credentials.user, credentials.password)
	}
	response, err := client.Do(request)
	if err != nil {
		return false, false
	}
	defer response.Body.Close()
	if kind == torr && response.StatusCode == http.StatusUnauthorized {
		return false, true
	}
	if response.StatusCode != http.StatusOK {
		return false, false
	}
	body, err := io.ReadAll(io.LimitReader(response.Body, 96*1024))
	if err != nil {
		return false, false
	}
	switch kind {
	case jackett:
		return bytes.Contains(bytes.ToLower(body), []byte("jackett")), false
	case torr:
		return bytes.HasPrefix(bytes.TrimSpace(bytes.ToLower(body)), []byte("matrix")) ||
			bytes.HasPrefix(bytes.TrimSpace(bytes.ToLower(body)), []byte("torrserver matrix")), false
	}
	return false, false
}

func portOpen(port int) bool {
	connection, err := net.DialTimeout("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)), 300*time.Millisecond)
	if err != nil {
		return false
	}
	connection.Close()
	return true
}

func lanAddresses() []string {
	interfaces, _ := net.Interfaces()
	var addresses []string
	seen := map[string]bool{}
	for _, device := range interfaces {
		if device.Flags&net.FlagUp == 0 || device.Flags&net.FlagLoopback != 0 {
			continue
		}
		bindings, _ := device.Addrs()
		for _, binding := range bindings {
			ip, _, err := net.ParseCIDR(binding.String())
			if err != nil || ip.To4() == nil || !ip.IsGlobalUnicast() || seen[ip.String()] {
				continue
			}
			addresses = append(addresses, ip.String())
			seen[ip.String()] = true
		}
	}
	// Connecting a UDP socket chooses the default route without sending packets.
	var preferred string
	if conn, err := net.DialUDP("udp4", nil, &net.UDPAddr{IP: net.IPv4(192, 0, 2, 1), Port: 9}); err == nil {
		preferred = conn.LocalAddr().(*net.UDPAddr).IP.String()
		conn.Close()
	}
	sort.SliceStable(addresses, func(a, b int) bool {
		return addresses[a] == preferred && addresses[b] != preferred
	})
	return addresses
}
