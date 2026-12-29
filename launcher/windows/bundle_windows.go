//go:build cinebox_bundle

// SPDX-License-Identifier: GPL-3.0-only
package main

import _ "embed"

//go:embed cinebox-web.zip
var webBundle []byte
