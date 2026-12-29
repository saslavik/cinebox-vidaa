// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"context"
	"errors"
	"runtime"
	"sync/atomic"
	"unsafe"

	"golang.org/x/sys/windows"
)

const (
	actionStart  = 101
	actionStop   = 102
	actionClose  = 103
	addressField = 104
)

var (
	user32             = windows.NewLazySystemDLL("user32.dll")
	gdi32              = windows.NewLazySystemDLL("gdi32.dll")
	registerClass      = user32.NewProc("RegisterClassExW")
	createWindow       = user32.NewProc("CreateWindowExW")
	defWindowProc      = user32.NewProc("DefWindowProcW")
	getMessage         = user32.NewProc("GetMessageW")
	translateMessage   = user32.NewProc("TranslateMessage")
	dispatchMessage    = user32.NewProc("DispatchMessageW")
	isDialogMessage    = user32.NewProc("IsDialogMessageW")
	setWindowText      = user32.NewProc("SetWindowTextW")
	sendMessage        = user32.NewProc("SendMessageW")
	enableWindow       = user32.NewProc("EnableWindow")
	showWindow         = user32.NewProc("ShowWindow")
	loadCursor         = user32.NewProc("LoadCursorW")
	setTimer           = user32.NewProc("SetTimer")
	killTimer          = user32.NewProc("KillTimer")
	destroyWindow      = user32.NewProc("DestroyWindow")
	postQuitMessage    = user32.NewProc("PostQuitMessage")
	messageBox         = user32.NewProc("MessageBoxW")
	setProcessDPIAware = user32.NewProc("SetProcessDPIAware")
	getDPIForSystem    = user32.NewProc("GetDpiForSystem")
	createFont         = gdi32.NewProc("CreateFontW")
	deleteObject       = gdi32.NewProc("DeleteObject")
	getStockObject     = gdi32.NewProc("GetStockObject")
	getModuleHandle    = windows.NewLazySystemDLL("kernel32.dll").NewProc("GetModuleHandleW")
)

type windowClass struct {
	size, style                        uint32
	windowProc                         uintptr
	classExtra, windowExtra            int32
	instance, icon, cursor, background uintptr
	menuName, className                *uint16
	smallIcon                          uintptr
}

type winMessage struct {
	window         uintptr
	message        uint32
	wparam, lparam uintptr
	time           uint32
	x, y           int32
	private        uint32
}

type appWindow struct {
	instance, window, start, stop, message, addresses uintptr
	rows                                              [3]uintptr
	font, heading                                     uintptr
	dpi                                               int
	actions                                           chan launcherAction
	cancelSetup                                       context.CancelFunc
	status                                            atomic.Value
	last                                              snapshot
	openedSetup, setupFailed                          bool
}

var app appWindow

func wide(value string) unsafe.Pointer { return unsafe.Pointer(windows.StringToUTF16Ptr(value)) }

func (a *appWindow) size(value int) uintptr { return uintptr((value*a.dpi + 48) / 96) }

func (a *appWindow) control(class, text string, x, y, width, height int, style, id, font uintptr) uintptr {
	const childVisible = 0x50000000
	control, _, _ := createWindow.Call(0, uintptr(wide(class)), uintptr(wide(text)), childVisible|style,
		a.size(x), a.size(y), a.size(width), a.size(height), a.window, id, a.instance, 0)
	sendMessage.Call(control, 0x0030, font, 1) // WM_SETFONT
	return control
}

func (a *appWindow) createControls() {
	const tabStop = 0x00010000
	const staticText = 0x80 // SS_NOPREFIX
	a.control("STATIC", "Cinebox", 24, 17, 555, 35, staticText, 0, a.heading)
	a.start = a.control("BUTTON", "Старт", 24, 66, 142, 38, tabStop, actionStart, a.font)
	a.stop = a.control("BUTTON", "Стоп", 179, 66, 142, 38, tabStop, actionStop, a.font)
	enableWindow.Call(a.start, 0)
	enableWindow.Call(a.stop, 0)
	for index, name := range []string{"Cinebox", "Jackett", "TorrServer"} {
		y := 132 + index*31
		a.control("STATIC", name, 24, y, 110, 26, staticText, 0, a.font)
		a.rows[index] = a.control("STATIC", "Проверка…", 138, y, 446, 26, staticText, uintptr(110+index), a.font)
	}
	a.message = a.control("STATIC", "", 24, 238, 558, 36, staticText, 0, a.font)
	const multilineReadOnly = 0x0004 | 0x0040 | 0x0800
	a.addresses = a.control("EDIT", "", 24, 276, 558, 73,
		tabStop|0x00800000|0x00200000|multilineReadOnly, addressField, a.font)
	showWindow.Call(a.addresses, 0)
}

func setEnabled(control uintptr, enabled bool) {
	if enabled {
		enableWindow.Call(control, 1)
	} else {
		enableWindow.Call(control, 0)
	}
}

func (a *appWindow) refresh() {
	status, ok := a.status.Load().(snapshot)
	if !ok || status == a.last {
		return
	}
	if status.closed {
		destroyWindow.Call(a.window)
		return
	}
	for index, text := range status.rows {
		setWindowText.Call(a.rows[index], uintptr(wide(text)))
	}
	message := status.message
	if status.setupURL != "" {
		if !a.openedSetup {
			a.openedSetup = true
			a.setupFailed = windows.ShellExecute(windows.Handle(a.window), windows.StringToUTF16Ptr("open"),
				windows.StringToUTF16Ptr(status.setupURL), nil, nil, 1) != nil
		}
		if a.setupFailed {
			message = "Введите ключ TMDB на этом компьютере: " + status.setupURL
		}
	}
	setWindowText.Call(a.message, uintptr(wide(message)))
	if status.urls != a.last.urls {
		setWindowText.Call(a.addresses, uintptr(wide(status.urls)))
		if status.urls == "" {
			showWindow.Call(a.addresses, 0)
		} else {
			showWindow.Call(a.addresses, 5)
		}
	}
	setEnabled(a.start, status.start)
	setEnabled(a.stop, status.stop)
	a.last = status
}

func windowProc(window uintptr, message uint32, wparam, lparam uintptr) uintptr {
	switch message {
	case 0x0111: // WM_COMMAND
		switch action := int(wparam & 0xffff); action {
		case actionStart, actionStop:
			app.request(action)
			return 0
		}
	case 0x0010: // WM_CLOSE
		app.request(actionClose)
		return 0
	case 0x0113: // WM_TIMER
		app.refresh()
		return 0
	case 0x0002: // WM_DESTROY
		killTimer.Call(window, 1)
		postQuitMessage.Call(0)
		return 0
	}
	result, _, _ := defWindowProc.Call(window, uintptr(message), wparam, lparam)
	return result
}

func (a *appWindow) request(action int) {
	var command = launcherAction{code: action}
	var cancel context.CancelFunc
	if a.cancelSetup != nil {
		a.cancelSetup()
		a.cancelSetup = nil
	}
	if action == actionStart {
		command.ctx, cancel = context.WithCancel(context.Background())
	}
	select {
	case a.actions <- command:
		a.cancelSetup = cancel
		enableWindow.Call(a.start, 0)
		enableWindow.Call(a.stop, 0)
	default:
		if cancel != nil {
			cancel()
		}
	}
}

func (a *appWindow) makeFont(points int, weight uintptr) uintptr {
	height := -int((points*a.dpi + 36) / 72)
	font, _, _ := createFont.Call(uintptr(height), 0, 0, 0, weight, 0, 0, 0, 1, 0, 0, 5, 0, uintptr(wide("Segoe UI")))
	if font == 0 {
		font, _, _ = getStockObject.Call(17) // DEFAULT_GUI_FONT
	}
	return font
}

func (a *appWindow) run() error {
	setProcessDPIAware.Call()
	a.dpi = 96
	if getDPIForSystem.Find() == nil {
		if dpi, _, _ := getDPIForSystem.Call(); dpi != 0 {
			a.dpi = int(dpi)
		}
	}
	a.instance, _, _ = getModuleHandle.Call(0)
	cursor, _, _ := loadCursor.Call(0, 32512) // IDC_ARROW
	class := windowClass{size: uint32(unsafe.Sizeof(windowClass{})), windowProc: windows.NewCallback(windowProc),
		instance: a.instance, cursor: cursor, background: 6, className: windows.StringToUTF16Ptr("CineboxVIDAA")}
	if atom, _, err := registerClass.Call(uintptr(unsafe.Pointer(&class))); atom == 0 {
		return err
	}
	const normalWindow = 0x00C00000 | 0x00080000 | 0x00020000
	const defaultPosition = 0x80000000
	window, _, err := createWindow.Call(0, uintptr(wide("CineboxVIDAA")), uintptr(wide("Cinebox для Hisense")), normalWindow,
		defaultPosition, defaultPosition, a.size(620), a.size(404), 0, 0, a.instance, 0)
	if window == 0 {
		return err
	}
	a.window, a.actions = window, make(chan launcherAction, 2)
	a.font, a.heading = a.makeFont(11, 400), a.makeFont(20, 600)
	defer deleteObject.Call(a.font)
	defer deleteObject.Call(a.heading)
	a.createControls()
	if timer, _, err := setTimer.Call(window, 1, 180, 0); timer == 0 {
		destroyWindow.Call(window)
		return err
	}
	showWindow.Call(window, 5)
	go newLauncher().run(a.actions, func(status snapshot) { a.status.Store(status) })
	var message winMessage
	for {
		result, _, err := getMessage.Call(uintptr(unsafe.Pointer(&message)), 0, 0, 0)
		if int32(result) == -1 {
			return err
		}
		if result == 0 {
			return nil
		}
		if handled, _, _ := isDialogMessage.Call(window, uintptr(unsafe.Pointer(&message))); handled == 0 {
			translateMessage.Call(uintptr(unsafe.Pointer(&message)))
			dispatchMessage.Call(uintptr(unsafe.Pointer(&message)))
		}
	}
}

func main() {
	runtime.LockOSThread()
	mutex, err := windows.CreateMutex(nil, false, windows.StringToUTF16Ptr(`Local\CineboxVIDAALauncher`))
	if mutex != 0 {
		defer windows.CloseHandle(mutex)
	}
	if errors.Is(err, windows.ERROR_ALREADY_EXISTS) {
		messageBox.Call(0, uintptr(wide("Окно Cinebox уже открыто.")), uintptr(wide("Cinebox")), 0x40)
		return
	}
	if err == nil {
		err = app.run()
	}
	if err != nil {
		messageBox.Call(0, uintptr(wide("Не удалось открыть окно Cinebox.\r\n"+err.Error())), uintptr(wide("Cinebox")), 0x10)
	}
}
