import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { getHomeStateDir } from "./config.mjs";

function writeServiceFile(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, content, { mode: 0o600 });
}

const psQuote = (value) => "'" + value.replaceAll("'", "''") + "'";
const xml = (value) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const systemdQuote = (value) => JSON.stringify(value.replaceAll("%", "%%"));

export function createServiceManager({
  role = "node", homeDir = getHomeStateDir(), platform = process.platform,
  userHome = os.homedir(), uid = process.getuid?.(), env = process.env, run = spawnSync,
} = {}) {
  if (!["node", "ui"].includes(role)) throw new Error("Service role must be node or ui.");
  if (!["darwin", "win32", "linux"].includes(platform)) throw new Error("Automatic startup is unavailable on this operating system.");
  const launchers = path.join(homeDir, "launchers");
  const isolated = path.resolve(homeDir) !== path.resolve(userHome, ".duoship");
  const suffix = isolated ? "-" + createHash("sha256").update(homeDir).digest("hex").slice(0, 12) : "";
  const label = (name) => `io.duoship.${name}${suffix}`;
  const plistDir = env.DUOSHIP_LAUNCH_AGENTS_DIR || (isolated ? launchers : path.join(userHome, "Library", "LaunchAgents"));
  const plist = (name) => path.join(plistDir, label(name) + ".plist");
  const task = (name) => (name === "node" ? "DuoShipPeerNode" : "DuoShipWorkbench") + suffix;
  const unit = (name) => `duoship-${name}${suffix}.service`;
  const unitDir = isolated ? launchers : path.join(env.XDG_CONFIG_HOME || path.join(userHome, ".config"), "systemd", "user");
  const entryFile = (name) => platform === "darwin" ? plist(name)
    : platform === "win32" ? path.join(launchers, `register-windows-session1${name === "node" ? "" : "-ui"}.ps1`)
    : path.join(unitDir, unit(name));

  function invoke(command, args) {
    return run(command, args, { encoding: "utf8", windowsHide: true, timeout: 30_000 });
  }

  function requireSuccess(result, action) {
    if (result?.status === 0) return;
    const reason = result?.error?.code || result?.signal || result?.status;
    throw new Error(`Could not ${action} the DuoShip ${role} service (${reason ?? "service manager unavailable"}).`);
  }

  function launchctl(...args) { return invoke("launchctl", args); }
  function systemctl(...args) { return invoke("systemctl", ["--user", ...args]); }
  function powershell(script) {
    return invoke("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script]);
  }

  function write(command, { launcherOnly = false } = {}) {
    const file = launcherOnly && platform === "linux" ? path.join(launchers, `duoship-${role}.service`) : entryFile(role);
    const envKeys = ["PATH", "DUOSHIP_HUB_PROJECT", "DUOSHIP_MESH_FILE", "DUOSHIP_NODE_TOKEN_FILE", "DUOSHIP_WORKSPACES_ROOT"];
    const variables = { DUOSHIP_HOME: homeDir, ...Object.fromEntries(envKeys
      .filter((key) => typeof env[key] === "string" && env[key]).map((key) => [key, env[key]])) };
    if (platform === "darwin") {
      const logDir = path.join(homeDir, "logs");
      fs.mkdirSync(logDir, { recursive: true, mode: 0o700 });
      writeServiceFile(file, [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
        '<plist version="1.0"><dict>',
        `  <key>Label</key><string>${label(role)}</string>`,
        '  <key>ProgramArguments</key><array>',
        ...command.map((arg) => "    <string>" + xml(arg) + "</string>"),
        '  </array>',
        '  <key>EnvironmentVariables</key><dict>',
        ...Object.entries(variables).map(([key, value]) => `    <key>${key}</key><string>${xml(value)}</string>`),
        '  </dict>',
        '  <key>RunAtLoad</key><true/>',
        '  <key>KeepAlive</key><true/>',
        `  <key>StandardOutPath</key><string>${xml(path.join(logDir, role + ".out.log"))}</string>`,
        `  <key>StandardErrorPath</key><string>${xml(path.join(logDir, role + ".err.log"))}</string>`,
        '</dict></plist>', '',
      ].join("\n"));
    } else if (platform === "win32") {
      const script = path.join(launchers, `start-duoship-${role}.ps1`);
      writeServiceFile(script, [
        ...Object.entries(variables).map(([key, value]) => `$env:${key} = ${psQuote(value)}`),
        "& " + command.map(psQuote).join(" "), "exit $LASTEXITCODE", "",
      ].join("\n"));
      writeServiceFile(file, [
        "$ErrorActionPreference = 'Stop'",
        '$Action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument ' +
          psQuote('-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + script + '"'),
        '$User = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name',
        '$Trigger = New-ScheduledTaskTrigger -AtLogOn -User $User',
        '$Principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited',
        '$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)',
        `Register-ScheduledTask -TaskName ${psQuote(task(role))} -Action $Action -Trigger $Trigger -Principal $Principal -Settings $Settings -Force | Out-Null`,
        `Start-ScheduledTask -TaskName ${psQuote(task(role))}`, '',
      ].join("\n"));
    } else {
      writeServiceFile(file, [
        "[Unit]", "Description=DuoShip " + role, "After=network-online.target",
        "", "[Service]",
        ...Object.entries(variables).map(([key, value]) => "Environment=" + systemdQuote(`${key}=${value}`)),
        "ExecStart=:" + command.map(systemdQuote).join(" "), "Restart=always", "RestartSec=3s",
        "", "[Install]", "WantedBy=default.target", "",
      ].join("\n"));
    }
    return file;
  }

  function status(name = role) {
    if (platform === "darwin") {
      const result = launchctl("print", `gui/${uid}/${label(name)}`);
      return { installed: fs.existsSync(plist(name)), running: result.status === 0 && /^\s*state = running\s*$/m.test(result.stdout) };
    }
    if (platform === "linux") {
      const result = systemctl("is-active", unit(name));
      return { installed: fs.existsSync(entryFile(name)), running: result.status === 0 };
    }
    const result = powershell(`$t = Get-ScheduledTask -TaskName ${psQuote(task(name))} -ErrorAction SilentlyContinue; if (!$t) { exit 1 }; $t.State`);
    return { installed: result.status === 0, running: result.stdout?.trim() === "Running" };
  }

  function stop(name = role, { replacing = false } = {}) {
    if (platform === "darwin") {
      const result = launchctl("bootout", `gui/${uid}/${label(name)}`);
      if (result.status !== 0 && fs.existsSync(plist(name))) launchctl("unload", plist(name));
      if (status(name).running) throw new Error(`The old DuoShip ${name} service is still running. Stop it and retry.`);
      if (!replacing && fs.existsSync(plist(name))) requireSuccess(launchctl("disable", `gui/${uid}/${label(name)}`), "disable");
    } else if (platform === "linux") {
      const result = systemctl(...(replacing ? ["stop"] : ["disable", "--now"]), unit(name));
      if (result.status !== 0 && (status(name).running || fs.existsSync(entryFile(name)))) requireSuccess(result, "stop");
    } else {
      const result = powershell(`$ErrorActionPreference = 'Stop'; $t = Get-ScheduledTask -TaskName ${psQuote(task(name))} -ErrorAction SilentlyContinue; if ($t) { if ($t.State -eq 'Running') { Stop-ScheduledTask -InputObject $t }${replacing ? "" : "; Disable-ScheduledTask -InputObject $t | Out-Null"} }`);
      requireSuccess(result, "stop");
    }
  }

  function start() {
    if (platform === "darwin") {
      launchctl("enable", `gui/${uid}/${label(role)}`);
      const result = launchctl("bootstrap", `gui/${uid}`, plist(role));
      if (result.status !== 0) requireSuccess(launchctl("load", "-w", plist(role)), "start");
    } else if (platform === "linux") {
      requireSuccess(systemctl("daemon-reload"), "reload");
      requireSuccess(systemctl("enable", "--now", isolated ? entryFile(role) : unit(role)), "start");
    } else {
      const file = entryFile(role);
      if (!fs.existsSync(file)) throw new Error("Install the DuoShip service first.");
      requireSuccess(invoke("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", file]), "start");
    }
  }

  return {
    writeLauncher: (command) => write(command, { launcherOnly: true }),
    install(command, { replaceUi = false } = {}) {
      if (replaceUi && role === "node") stop("ui", { replacing: false });
      stop(role, { replacing: true });
      const file = write(command);
      start();
      return file;
    },
    restart() {
      if (!fs.existsSync(entryFile(role))) throw new Error("Install the DuoShip service first.");
      stop(role, { replacing: true });
      start();
    },
    stop,
    status,
  };
}
