// SPDX-License-Identifier: GPL-3.0-only
package main

import (
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"golang.org/x/sys/windows"
)

type ownedProcess struct {
	job  windows.Handle
	done chan struct{}
}

func launch(program string, args []string, directory string, env []string, logPath string) (*ownedProcess, error) {
	log, err := os.OpenFile(logPath, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0600)
	if err != nil {
		return nil, err
	}
	defer log.Close()
	job, err := windows.CreateJobObject(nil, nil)
	if err != nil {
		return nil, err
	}
	limits := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{}
	limits.BasicLimitInformation.LimitFlags = windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
	if _, err = windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err != nil {
		windows.CloseHandle(job)
		return nil, err
	}
	cmd := exec.Command(program, args...)
	cmd.Dir, cmd.Env, cmd.Stdout, cmd.Stderr = directory, env, log, log
	cmd.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: windows.CREATE_NO_WINDOW}
	if err = cmd.Start(); err != nil {
		windows.CloseHandle(job)
		return nil, err
	}
	process, err := windows.OpenProcess(windows.PROCESS_SET_QUOTA|windows.PROCESS_TERMINATE, false, uint32(cmd.Process.Pid))
	if err == nil {
		err = windows.AssignProcessToJobObject(job, process)
		windows.CloseHandle(process)
	}
	if err != nil {
		cmd.Process.Kill()
		cmd.Wait()
		windows.CloseHandle(job)
		return nil, err
	}
	child := &ownedProcess{job: job, done: make(chan struct{})}
	go func() {
		cmd.Wait()
		close(child.done)
	}()
	return child, nil
}

type service struct {
	kind    serviceKind
	port    int
	child   *ownedProcess
	scm     windows.Handle
	started time.Time
	problem string
}

func (s *service) owned() bool { return s.child != nil || s.scm != 0 }

func (s *service) reap() {
	if s.child == nil {
		return
	}
	select {
	case <-s.child.done:
		windows.CloseHandle(s.child.job)
		s.child = nil
		s.problem = "Завершился · проверьте журнал"
	default:
	}
}

func (s *service) base() string { return fmt.Sprintf("http://127.0.0.1:%d", s.port) }

func (s *service) check(l *launcher) (string, bool) {
	s.reap()
	var credentials login
	if s.kind == torr && l.root != "" {
		credentials = localTorrLogin(l.root)
	}
	ready, authRequired := probe(l.client, s.kind, s.base(), credentials)
	if ready {
		if s.owned() {
			return "Работает", true
		}
		return "Работает · запущен отдельно", true
	}
	if authRequired {
		return "Проверьте логин и пароль в Cinebox", false
	}
	if s.problem != "" {
		return s.problem, false
	}
	if s.owned() && time.Since(s.started) < 25*time.Second {
		return "Запускается…", false
	}
	if s.owned() {
		return "Не отвечает · проверьте журнал", false
	}
	if portOpen(s.port) {
		return fmt.Sprintf("Порт %d занят · сервис не отвечает", s.port), false
	}
	return "Остановлен", false
}

func installedPath(directory, file string) string {
	if directory == "" {
		return ""
	}
	return filepath.Join(directory, file)
}

func findProgram(paths ...string) string {
	for _, file := range paths {
		if file != "" {
			if info, err := os.Stat(file); err == nil && info.Mode().IsRegular() {
				return file
			}
		}
	}
	return ""
}

func findOnPath(name string) string {
	file, err := exec.LookPath(name)
	if err != nil {
		return ""
	}
	return file
}

// A service that was active before Start belongs to the Windows administrator.
func startJackettService() (handle windows.Handle, installed bool, err error) {
	manager, err := windows.OpenSCManager(nil, nil, windows.SC_MANAGER_CONNECT)
	if err != nil {
		return 0, false, err
	}
	defer windows.CloseServiceHandle(manager)
	name := windows.StringToUTF16Ptr("Jackett")
	query, err := windows.OpenService(manager, name, windows.SERVICE_QUERY_STATUS)
	if errors.Is(err, windows.ERROR_SERVICE_DOES_NOT_EXIST) {
		return 0, false, nil
	}
	if err != nil {
		return 0, true, err
	}
	var state windows.SERVICE_STATUS
	err = windows.QueryServiceStatus(query, &state)
	windows.CloseServiceHandle(query)
	if err != nil || state.CurrentState != windows.SERVICE_STOPPED {
		return 0, true, err
	}
	handle, err = windows.OpenService(manager, name, windows.SERVICE_START|windows.SERVICE_STOP|windows.SERVICE_QUERY_STATUS)
	if err != nil {
		return 0, true, err
	}
	if err = windows.StartService(handle, 0, nil); err != nil {
		windows.CloseServiceHandle(handle)
		if errors.Is(err, windows.ERROR_SERVICE_ALREADY_RUNNING) {
			err = nil
		}
		return 0, true, err
	}
	return handle, true, nil
}

func stopJackettService(handle windows.Handle) error {
	var state windows.SERVICE_STATUS
	requested := false
	for deadline := time.Now().Add(8 * time.Second); time.Now().Before(deadline); {
		if err := windows.QueryServiceStatus(handle, &state); err != nil {
			return err
		}
		if state.CurrentState == windows.SERVICE_STOPPED {
			return nil
		}
		if !requested && state.CurrentState != windows.SERVICE_START_PENDING && state.CurrentState != windows.SERVICE_STOP_PENDING {
			err := windows.ControlService(handle, windows.SERVICE_CONTROL_STOP, &state)
			if errors.Is(err, windows.ERROR_SERVICE_NOT_ACTIVE) {
				return nil
			}
			if err != nil {
				return err
			}
			requested = true
		}
		time.Sleep(200 * time.Millisecond)
	}
	return errors.New("истекло время ожидания остановки Jackett")
}

func (s *service) start(l *launcher) {
	s.reap()
	s.problem = ""
	if s.owned() || portOpen(s.port) {
		return
	}
	var program, directory string
	var args, env []string
	data := filepath.Join(l.root, ".cinebox")
	switch s.kind {
	case cinebox:
		program = findProgram(findOnPath("node.exe"), installedPath(os.Getenv("ProgramFiles"), `nodejs\node.exe`),
			installedPath(os.Getenv("ProgramW6432"), `nodejs\node.exe`))
		if program == "" {
			s.problem = "Установите Node.js 22 или новее"
			return
		}
		directory, args = l.root, []string{"server.js"}
		env = append(os.Environ(), "HOST=0.0.0.0", "PORT="+strconv.Itoa(s.port))
	case jackett:
		handle, installed, err := startJackettService()
		if err != nil {
			if errors.Is(err, windows.ERROR_ACCESS_DENIED) {
				s.problem = "Запустите службу Jackett с правами администратора"
			} else {
				s.problem = "Не удалось запустить службу Jackett"
			}
			return
		}
		if installed {
			s.scm, s.started = handle, time.Now()
			if handle == 0 {
				s.problem = "Служба запущена · проверьте порт 9117"
			}
			return
		}
		program = findProgram(filepath.Join(l.root, "tools", "Jackett", "JackettConsole.exe"),
			installedPath(os.Getenv("ProgramData"), `Jackett\JackettConsole.exe`), findOnPath("JackettConsole.exe"))
		if program == "" {
			s.problem = "Установите Jackett или распакуйте его в tools\\Jackett"
			return
		}
		directory = filepath.Dir(program)
	case torr:
		for _, name := range []string{"TorrServer-windows-amd64.exe", "TorrServer.exe", "TorrServer-gst-windows-amd64.exe"} {
			program = findProgram(filepath.Join(l.root, "tools", name), findOnPath(name))
			if program != "" {
				break
			}
		}
		if program == "" {
			s.problem = "Положите TorrServer-windows-amd64.exe в папку tools"
			return
		}
		directory = filepath.Dir(program)
		torrData := filepath.Join(data, "torrserver")
		if err := os.MkdirAll(torrData, 0700); err != nil {
			s.problem = "Не удалось создать папку данных TorrServer"
			return
		}
		args = []string{"--ip", "127.0.0.1", "--port", strconv.Itoa(s.port), "--path", torrData}
		if findProgram(filepath.Join(torrData, "accs.db")) != "" {
			args = append(args, "--httpauth")
		}
	}
	child, err := launch(program, args, directory, env, filepath.Join(data, strings.ToLower(string(s.kind))+"-windows.log"))
	if err != nil {
		s.problem = "Не удалось запустить · проверьте права и файл программы"
		return
	}
	s.child, s.started = child, time.Now()
}

func (s *service) stop() bool {
	s.problem = ""
	if s.child != nil {
		child := s.child
		windows.CloseHandle(child.job) // KILL_ON_JOB_CLOSE also stops descendants such as FFmpeg.
		s.child = nil
		select {
		case <-child.done:
		case <-time.After(3 * time.Second):
			s.problem = "Процесс ещё завершает работу"
			return false
		}
	}
	if s.scm != 0 {
		if err := stopJackettService(s.scm); err != nil {
			s.problem = "Не удалось остановить службу Jackett"
			return false
		}
		windows.CloseServiceHandle(s.scm)
		s.scm = 0
	}
	return true
}

type launcher struct {
	root     string
	client   *http.Client
	services []*service
}

type snapshot struct {
	rows          [3]string
	message, urls string
	start, stop   bool
	closed        bool
}

func newLauncher() *launcher {
	root := ""
	if file, err := os.Executable(); err == nil {
		candidate := filepath.Dir(file)
		if findProgram(filepath.Join(candidate, "server.js")) != "" {
			root = candidate
		}
	}
	port, err := strconv.Atoi(os.Getenv("PORT"))
	if err != nil || port < 1 || port > 65535 {
		port = 8080
	}
	return &launcher{root, localClient(), []*service{{kind: cinebox, port: port}, {kind: jackett, port: 9117}, {kind: torr, port: 8090}}}
}

func (l *launcher) inspect() snapshot {
	var result snapshot
	if l.root == "" {
		result.message = "Распакуйте архив Cinebox и откройте EXE рядом с server.js."
		return result
	}
	result.start = true
	allReady := true
	for index, s := range l.services {
		message, ready := s.check(l)
		result.rows[index] = message
		result.stop = result.stop || s.owned()
		allReady = allReady && ready
	}
	result.message = "Адрес для ТВ появится, когда ответят все три сервиса."
	if allReady {
		for _, address := range lanAddresses() {
			base := fmt.Sprintf("http://%s:%d", address, l.services[0].port)
			if ready, _ := probe(l.client, cinebox, base, login{}); ready {
				result.urls += base + "/\r\n"
			}
		}
		result.message = "Откройте этот адрес в браузере телевизора."
		if result.urls == "" {
			result.message = "Сервисы готовы. Подключите компьютер к домашней сети."
		}
	}
	return result
}

func (l *launcher) run(actions <-chan int, publish func(snapshot)) {
	tick := time.NewTicker(3 * time.Second)
	defer tick.Stop()
	current := l.inspect()
	publish(current)
	for {
		select {
		case <-tick.C:
		case action := <-actions:
			busy := current
			busy.start, busy.stop, busy.urls = false, false, ""
			switch action {
			case actionStart:
				busy.message = "Запускаем сервисы…"
				publish(busy)
				if l.root != "" {
					if err := os.MkdirAll(filepath.Join(l.root, ".cinebox"), 0700); err == nil {
						for _, s := range l.services {
							s.start(l)
						}
					} else {
						l.services[0].problem = "Нет доступа к папке .cinebox"
					}
				}
			case actionStop, actionClose:
				busy.message = "Останавливаем запущенные сервисы…"
				publish(busy)
				stopped := true
				for index := len(l.services) - 1; index >= 0; index-- {
					stopped = l.services[index].stop() && stopped
				}
				if action == actionClose && stopped {
					publish(snapshot{closed: true})
					return
				}
			}
		}
		current = l.inspect()
		publish(current)
	}
}
