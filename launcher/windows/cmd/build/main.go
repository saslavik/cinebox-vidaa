// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"archive/zip"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"time"
)

type entry struct{ name, source string }

func addFile(archive *zip.Writer, name, source string) error {
	input, err := os.Open(source)
	if err != nil {
		return err
	}
	defer input.Close()
	// Fixed names and ZIP timestamps keep the embedded web app reproducible.
	output, err := archive.CreateHeader(&zip.FileHeader{
		Name: filepath.ToSlash(name), Method: zip.Deflate, Modified: time.Date(1980, 1, 1, 0, 0, 0, 0, time.UTC),
	})
	if err != nil {
		return err
	}
	_, err = io.Copy(output, input)
	return err
}

func makeZIP(target string, entries []entry) error {
	file, err := os.Create(target)
	if err != nil {
		return err
	}
	archive := zip.NewWriter(file)
	for _, item := range entries {
		err = filepath.WalkDir(item.source, func(name string, file fs.DirEntry, err error) error {
			if err != nil || file.IsDir() {
				return err
			}
			if !file.Type().IsRegular() {
				return fmt.Errorf("cannot package non-regular file %s", name)
			}
			if file.Name() == ".DS_Store" {
				return nil
			}
			relative, err := filepath.Rel(item.source, name)
			if err != nil {
				return err
			}
			return addFile(archive, filepath.Join(item.name, relative), name)
		})
		if err != nil {
			break
		}
	}
	return errors.Join(err, archive.Close(), file.Close())
}

func build(outputDirectory string) error {
	output, err := filepath.Abs(outputDirectory)
	if err != nil {
		return err
	}
	root, err := filepath.Abs("../..")
	if err != nil {
		return err
	}
	stage, err := os.MkdirTemp("", "cinebox-build-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(stage)
	executable := "go"
	if runtime.GOOS == "windows" {
		executable += ".exe"
	}
	goBinary := filepath.Join(runtime.GOROOT(), "bin", executable)
	dependency := exec.Command(goBinary, "list", "-m", "-f", "{{.Dir}}", "golang.org/x/sys")
	dependency.Stderr = os.Stderr
	module, err := dependency.Output()
	if err != nil || strings.TrimSpace(string(module)) == "" {
		return errors.New("run go mod download before building Cinebox")
	}
	modulePath := strings.TrimSpace(string(module))
	licenses := []entry{
		{"licenses/Go.txt", filepath.Join(runtime.GOROOT(), "LICENSE")},
		{"licenses/Go-PATENTS.txt", filepath.Join(runtime.GOROOT(), "PATENTS")},
		{"licenses/golang-x-sys.txt", filepath.Join(modulePath, "LICENSE")},
		{"licenses/golang-x-sys-PATENTS.txt", filepath.Join(modulePath, "PATENTS")},
	}
	var web []entry
	for _, name := range []string{"server.js", "package.json", "lib", "public", "README.md", "NOTICE", "LICENSE"} {
		web = append(web, entry{name, filepath.Join(root, name)})
	}
	if err := makeZIP(filepath.Join(stage, "cinebox-web.zip"), append(web, licenses...)); err != nil {
		return err
	}
	files, err := os.ReadDir(".")
	if err != nil {
		return err
	}
	for _, file := range files {
		name := file.Name()
		if !file.Type().IsRegular() || (filepath.Ext(name) != ".go" && name != "go.mod" && name != "go.sum") {
			continue
		}
		data, err := os.ReadFile(name)
		if err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(stage, name), data, 0600); err != nil {
			return err
		}
	}
	if err := os.MkdirAll(output, 0755); err != nil {
		return err
	}
	exe := filepath.Join(output, "Cinebox.exe")
	compiler := exec.Command(goBinary, "build", "-mod=readonly", "-trimpath", "-buildvcs=false", "-tags", "cinebox_bundle", "-ldflags=-H windowsgui -s -w", "-o", exe, ".")
	compiler.Dir = stage
	compiler.Env = append(os.Environ(), "GOOS=windows", "GOARCH=amd64", "CGO_ENABLED=0")
	compiler.Stdout, compiler.Stderr = os.Stdout, os.Stderr
	if err := compiler.Run(); err != nil {
		return err
	}
	archive := filepath.Join(output, "Cinebox-Windows-x64.zip")
	release := []entry{{"Cinebox.exe", exe}, {"README.md", filepath.Join(root, "README.md")},
		{"LICENSE", filepath.Join(root, "LICENSE")}, {"NOTICE", filepath.Join(root, "NOTICE")}}
	if err := makeZIP(archive, append(release, licenses...)); err != nil {
		return err
	}
	fmt.Println(exe)
	fmt.Println(archive)
	return nil
}

func main() {
	output := flag.String("out", "../../dist", "destination directory for Cinebox.exe and ZIP")
	flag.Parse()
	if err := build(*output); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
