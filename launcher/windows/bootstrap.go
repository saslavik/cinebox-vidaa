// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"archive/zip"
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path"
	"path/filepath"
	"strings"
	"time"
)

type downloadPackage struct {
	name, version, source, checksum, executable string
	zipped                                      bool
}

// Pin both the official version and the published SHA-256. A new version requires
// updating both values and rerunning the Windows first-start check.
var (
	nodePackage = downloadPackage{"Node.js", "v22.24.0",
		"https://nodejs.org/dist/v22.24.0/node-v22.24.0-win-x64.zip",
		"4263b6f719b291ceec663d4416100e745429f3981e76eb97d362409e635e3366",
		"node-v22.24.0-win-x64/node.exe", true}
	jackettPackage = downloadPackage{"Jackett", "v0.25.350",
		"https://github.com/Jackett/Jackett/releases/download/v0.25.350/Jackett.Binaries.Windows.zip",
		"5bd57a02f33f412362e6626807220c45f030996ce627a5b96d0f69a509cbf211",
		"Jackett/JackettConsole.exe", true}
	torrPackage = downloadPackage{"TorrServer", "MatriX.153",
		"https://github.com/YouROK/TorrServer/releases/download/MatriX.153/TorrServer-windows-amd64.exe",
		"3a20750b92ba0018fa49fac86a05e9dd06d15dd7dbe183c84664f919479eca2f",
		"TorrServer-windows-amd64.exe", false}
)

const maxRuntimeDownload = 160 << 20
const maxUnpackedSize = 512 << 20

func downloadClient() *http.Client {
	return &http.Client{
		Timeout: 8 * time.Minute,
		CheckRedirect: func(request *http.Request, previous []*http.Request) error {
			if len(previous) >= 5 || request.URL.Scheme != "https" {
				return errors.New("unexpected download redirect")
			}
			switch request.URL.Host {
			case "nodejs.org", "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com":
				return nil
			}
			return errors.New("unexpected download host")
		},
	}
}

type downloadProgress struct {
	written, total int64
	last           time.Time
	update         func(int)
}

func (p *downloadProgress) Write(chunk []byte) (int, error) {
	p.written += int64(len(chunk))
	if p.total > 0 && time.Since(p.last) >= 200*time.Millisecond {
		p.update(int(p.written * 100 / p.total))
		p.last = time.Now()
	}
	return len(chunk), nil
}

func download(ctx context.Context, client *http.Client, pkg downloadPackage, target string, update func(int)) error {
	request, err := http.NewRequestWithContext(ctx, http.MethodGet, pkg.source, nil)
	if err != nil {
		return err
	}
	response, err := client.Do(request)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("download responded with HTTP %d", response.StatusCode)
	}
	if response.ContentLength > maxRuntimeDownload {
		return errors.New("download is too large")
	}
	output, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if err != nil {
		return err
	}
	hash := sha256.New()
	progress := &downloadProgress{total: response.ContentLength, update: update}
	size, err := io.Copy(io.MultiWriter(output, hash, progress), io.LimitReader(response.Body, maxRuntimeDownload+1))
	closeErr := output.Close()
	if err != nil || closeErr != nil {
		return errors.Join(err, closeErr)
	}
	if size > maxRuntimeDownload || fmt.Sprintf("%x", hash.Sum(nil)) != pkg.checksum {
		return errors.New("download size or SHA-256 did not match")
	}
	return nil
}

type cancellableReader struct {
	context.Context
	io.Reader
}

func (r cancellableReader) Read(buffer []byte) (int, error) {
	if err := r.Err(); err != nil {
		return 0, err
	}
	return r.Reader.Read(buffer)
}

func unpackZIP(ctx context.Context, files []*zip.File, directory string, allow func(string) bool) error {
	var total uint64
	for _, entry := range files {
		name := strings.TrimSuffix(entry.Name, "/")
		relative := filepath.FromSlash(name)
		if name == "." || name != path.Clean(name) || strings.ContainsAny(name, `\:`) || !filepath.IsLocal(relative) {
			return errors.New("unsafe ZIP path")
		}
		if entry.FileInfo().IsDir() || !allow(name) {
			continue
		}
		if !entry.Mode().IsRegular() || entry.UncompressedSize64 > maxUnpackedSize-total {
			return errors.New("invalid or oversized ZIP entry")
		}
		total += entry.UncompressedSize64
		target := filepath.Join(directory, relative)
		if err := os.MkdirAll(filepath.Dir(target), 0700); err != nil {
			return err
		}
		if err := saveZIPEntry(ctx, entry, target); err != nil {
			return err
		}
	}
	return ctx.Err()
}

func saveZIPEntry(ctx context.Context, entry *zip.File, target string) error {
	input, err := entry.Open()
	if err != nil {
		return err
	}
	defer input.Close()
	output, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0700)
	if err != nil {
		return err
	}
	_, err = io.Copy(output, cancellableReader{ctx, input})
	return errors.Join(err, output.Close())
}

func regularFile(name string) bool {
	info, err := os.Stat(name)
	return err == nil && info.Mode().IsRegular()
}

// Only a complete staged installation becomes visible to the launcher.
func installDirectory(ctx context.Context, directory, required string, fill func(string) error) error {
	if regularFile(filepath.Join(directory, required)) {
		return nil
	}
	parent := filepath.Dir(directory)
	if err := os.MkdirAll(parent, 0700); err != nil {
		return err
	}
	stage, err := os.MkdirTemp(parent, ".install-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	if err := fill(stage); err != nil {
		return err
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	if !regularFile(filepath.Join(stage, required)) {
		return errors.New("expected file is missing from package")
	}
	return os.Rename(stage, directory)
}

func installedRuntime(data string, pkg downloadPackage) string {
	return filepath.Join(data, "runtime", pkg.name, pkg.version, filepath.FromSlash(pkg.executable))
}

func provision(ctx context.Context, client *http.Client, data string, pkg downloadPackage, update func(string)) (string, error) {
	directory := filepath.Join(data, "runtime", pkg.name, pkg.version)
	err := installDirectory(ctx, directory, filepath.FromSlash(pkg.executable), func(stage string) error {
		file := filepath.Join(stage, pkg.executable)
		if pkg.zipped {
			file = filepath.Join(stage, "download.zip")
		}
		update("Скачиваем " + pkg.name + "…")
		if err := download(ctx, client, pkg, file, func(percent int) {
			update(fmt.Sprintf("Скачиваем %s · %d%%", pkg.name, percent))
		}); err != nil {
			return err
		}
		if !pkg.zipped {
			return nil
		}
		update("Распаковываем " + pkg.name + "…")
		reader, err := zip.OpenReader(file)
		if err != nil {
			return err
		}
		// Cinebox runs Node directly and does not need npm or its files.
		allowed := func(name string) bool {
			return pkg.name != nodePackage.name || name == pkg.executable || name == path.Dir(pkg.executable)+"/LICENSE"
		}
		err = unpackZIP(ctx, reader.File, stage, allowed)
		return errors.Join(err, reader.Close(), os.Remove(file))
	})
	return installedRuntime(data, pkg), err
}
