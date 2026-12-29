/* SPDX-License-Identifier: GPL-3.0-only */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: pause } = require('node:timers/promises');
const { getBonjourHostname } = require('../lib/lan');

const root = fs.realpathSync(path.join(__dirname, '..'));
const data = path.join(root, '.cinebox');
const lock = path.join(data, 'mac-services.lock');
const pidFile = path.join(data, 'server.pid');
const logFile = path.join(data, 'server.log');
const port = Number(process.env.PORT || 8080);
const launchctl = '/bin/launchctl';
const agents = [
  { name: 'Jackett', label: 'sh.brew.jackett', port: 9117 },
  { name: 'TorrServer', label: 'torrserver', port: 8090 }
];

function system(command, args) {
  return spawnSync(command, args, { encoding: 'utf8', timeout: 12000 });
}

function listening(port, pid) {
  const args = ['-nP', '-iTCP:' + port, '-sTCP:LISTEN', '-t'];
  if (pid) args.unshift('-a', '-p', String(pid));
  const result = system('/usr/sbin/lsof', args);
  if (result.status === 1 && !result.stdout) return [];
  if (result.status !== 0) throw new Error('Не удалось проверить TCP-порт ' + port + '.');
  return [...new Set(result.stdout.trim().split(/\s+/).map(Number).filter((pid) => Number.isInteger(pid) && pid > 1))];
}

function ownsCinebox(pid) {
  if (!Number.isInteger(pid) || pid < 2) return false;
  const command = system('/bin/ps', ['-ww', '-p', String(pid), '-o', 'comm=,command=']);
  if (command.status !== 0) return false;
  const line = command.stdout.trim();
  if (!/(?:^|\/)node\s/.test(line) ||
    !(line.endsWith(' server.js') || line.endsWith(' ' + path.join(root, 'server.js')))) return false;
  const current = system('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn']);
  return current.status === 0 && current.stdout.split('\n').includes('n' + root);
}

function cineboxPid() {
  let saved;
  try {
    saved = Number(fs.readFileSync(pidFile, 'utf8').trim());
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (ownsCinebox(saved)) return saved;
  return listening(port).find(ownsCinebox);
}

async function waitFor(predicate, message) {
  const deadline = Date.now() + 15000;
  do {
    if (predicate()) return;
    await pause(250);
  } while (Date.now() < deadline);
  throw new Error(message);
}

function launchEnvironment() {
  const env = { ...process.env };
  for (const [variable, tool] of [['CINEBOX_FFMPEG', 'ffmpeg'], ['CINEBOX_FFPROBE', 'ffprobe']]) {
    const bundled = path.join(data, 'bin', tool);
    if (!env[variable] && fs.existsSync(bundled) && system('/usr/bin/which', [tool]).status !== 0) {
      env[variable] = bundled;
    }
  }
  return env;
}

async function startCinebox() {
  let pid = cineboxPid();
  if (!pid) {
    if (listening(port).length) throw new Error('Порт ' + port + ' занят другим процессом.');
    const log = fs.openSync(logFile, 'a', 0o600);
    let child;
    try {
      child = spawn(process.execPath, ['server.js'], {
        cwd: root, detached: true, env: launchEnvironment(), stdio: ['ignore', log, log]
      });
    } finally {
      fs.closeSync(log);
    }
    await once(child, 'spawn');
    pid = child.pid;
    child.unref();
  }
  fs.writeFileSync(pidFile, String(pid) + '\n', { mode: 0o600 });
  await waitFor(() => listening(port, pid).length > 0, 'Cinebox не открыл порт ' + port + '. Проверьте .cinebox/server.log.');
  console.log('Cinebox запущен.');
  const bonjourHostname = getBonjourHostname();
  if (bonjourHostname && (process.env.HOST || '0.0.0.0') === '0.0.0.0') {
    console.log('  Для телевизора: http://' + bonjourHostname + ':' + port + '/');
  }
  for (const address of Object.values(os.networkInterfaces()).flat()) {
    if (address.family === 'IPv4' && !address.internal) {
      console.log('  Для телевизора: http://' + address.address + ':' + port + '/');
    }
  }
}

async function stopCinebox() {
  const pid = cineboxPid();
  if (pid) {
    const group = Number(system('/bin/ps', ['-p', String(pid), '-o', 'pgid=']).stdout?.trim());
    try {
      process.kill(group === pid ? -pid : pid, 'SIGTERM');
    } catch (error) {
      if (error.code !== 'ESRCH') throw error;
    }
    await waitFor(() => !ownsCinebox(pid), 'Cinebox всё ещё запущен.');
  }
  if (listening(port).length) throw new Error('Порт ' + port + ' занят другим процессом.');
  fs.rmSync(pidFile, { force: true });
  console.log('Cinebox остановлен.');
}

function agentStatus(agent) {
  const result = system(launchctl, ['print', agent.target]);
  if (result.error) throw result.error;
  if (result.status !== 0) return { loaded: false };
  const rawPid = result.stdout.match(/^\s*pid = (\d+)$/m);
  return { loaded: true, pid: rawPid && Number(rawPid[1]) };
}

async function startAgent(agent) {
  const status = agentStatus(agent);
  let result;
  if (!status.loaded) result = system(launchctl, ['bootstrap', agent.domain, agent.plist]);
  else if (!status.pid) result = system(launchctl, ['kickstart', agent.target]);
  if (result && result.status !== 0) throw new Error(result.stderr?.trim() || 'Не удалось запустить LaunchAgent.');
  await waitFor(() => {
    const pid = agentStatus(agent).pid;
    return pid && listening(agent.port, pid).length > 0;
  }, 'LaunchAgent не открыл порт ' + agent.port + '.');
  console.log(agent.name + ' запущен.');
}

async function stopAgent(agent) {
  const status = agentStatus(agent);
  if (status.loaded) {
    const result = system(launchctl, ['bootout', agent.target]);
    if (result.status !== 0 && agentStatus(agent).loaded) {
      throw new Error(result.stderr?.trim() || 'Не удалось остановить LaunchAgent.');
    }
    await waitFor(() => !agentStatus(agent).loaded && (!status.pid || !listening(agent.port, status.pid).length),
      'LaunchAgent всё ещё запущен.');
  }
  if (listening(agent.port).length) throw new Error('Порт ' + agent.port + ' слушает процесс вне LaunchAgent.');
  console.log(agent.name + ' остановлен.');
}

async function main() {
  const action = process.argv[2];
  if (process.platform !== 'darwin') throw new Error('Управление этими службами доступно на macOS.');
  if (!['start', 'stop'].includes(action)) throw new Error('Используйте npm run mac:start или npm run mac:stop.');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Укажите действительный PORT.');

  const domain = 'gui/' + process.getuid();
  for (const agent of agents) {
    agent.domain = domain;
    agent.target = domain + '/' + agent.label;
    agent.plist = path.join(os.homedir(), 'Library', 'LaunchAgents', agent.label + '.plist');
    if (action === 'start' && !fs.existsSync(agent.plist)) {
      throw new Error('Не найден LaunchAgent ' + agent.name + '. Настройте его запуск по инструкции в README.');
    }
  }

  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  let fd;
  try {
    fd = fs.openSync(lock, 'wx', 0o600);
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('Уже выполняется другая команда запуска или остановки.');
    throw error;
  }
  fs.closeSync(fd);
  process.once('exit', () => fs.rmSync(lock, { force: true }));
  process.once('SIGINT', () => process.exit(130));
  process.once('SIGTERM', () => process.exit(143));

  const steps = action === 'start'
    ? [...agents.map((agent) => [agent.name, () => startAgent(agent)]), ['Cinebox', startCinebox]]
    : [['Cinebox', stopCinebox], ...[...agents].reverse().map((agent) => [agent.name, () => stopAgent(agent)])];
  for (const [name, run] of steps) {
    try {
      await run();
    } catch (error) {
      console.error(name + ': ' + error.message);
      process.exitCode = 1;
    }
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
