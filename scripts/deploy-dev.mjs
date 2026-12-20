import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const desktopDir = join(root, 'desktop')
const productName = 'FusionBambu3mfDev'

function fail(message) {
  throw new Error(message)
}

function run(command, args, cwd) {
  const result = process.platform === 'win32'
    ? spawnSync([command, ...args].join(' '), { cwd, stdio: 'inherit', env: process.env, shell: true })
    : spawnSync(command, args, { cwd, stdio: 'inherit', env: process.env })
  if (result.error) fail(`${command} 无法启动: ${result.error.message}`)
  if (result.status !== 0) fail(`${command} ${args.join(' ')} 退出 ${result.status ?? 1}`)
}

function ensureDevIcons() {
  const iconsDir = join(desktopDir, 'src-tauri', 'icons-dev')
  const required = ['icon.icns', 'icon.ico', '32x32.png', '128x128.png', '128x128@2x.png', '.icon-set.json']
  const sources = [
    join(root, 'assets', 'icons', 'dev', 'logo.svg'),
    join(root, 'assets', 'icons', 'dev', 'set.json'),
    join(root, 'scripts', 'icons.mjs'),
  ].filter((p) => existsSync(p))

  const allPresent = required.every((name) => existsSync(join(iconsDir, name)))
  if (allPresent) {
    let validMeta = false
    try {
      const meta = JSON.parse(readFileSync(join(iconsDir, '.icon-set.json'), 'utf8'))
      validMeta = meta.set === 'dev' && meta.source === 'logo.svg'
    } catch {
      validMeta = false
    }
    const newestSource = sources.length ? Math.max(...sources.map((p) => statSync(p).mtimeMs)) : 0
    const oldestOutput = Math.min(...required.map((name) => statSync(join(iconsDir, name)).mtimeMs))
    if (validMeta && newestSource <= oldestOutput) return iconsDir
  }

  console.log('开发版图标缺失或已过期，重新生成')
  run('node', ['scripts/icons.mjs', '--set', 'dev'], root)
  for (const name of required) {
    if (!existsSync(join(iconsDir, name))) fail(`生成后仍缺少 ${join(iconsDir, name)}`)
  }
  return iconsDir
}

function refreshWindowsIconCache(exePath) {
  try {
    spawnSync('ie4uinit.exe', ['-show'], { stdio: 'ignore' })
  } catch {
    // 刷新图标缓存属于尽力而为，不阻断部署。
  }
  const psScript = [
    "$ErrorActionPreference = 'SilentlyContinue'",
    "Add-Type -TypeDefinition @'",
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class FusionBambuShellNotify {',
    '  [DllImport("shell32.dll")]',
    '  public static extern void SHChangeNotify(int wEventId, uint uFlags, IntPtr dwItem1, IntPtr dwItem2);',
    '  [DllImport("shell32.dll", CharSet = CharSet.Unicode, EntryPoint = "SHChangeNotify")]',
    '  public static extern void SHChangeNotifyPath(int wEventId, uint uFlags, string dwItem1, IntPtr dwItem2);',
    '}',
    "'@",
    '$name = $env:FB_PRODUCT_NAME',
    '$paths = @($env:FB_ICON_EXE)',
    "$desktop = [Environment]::GetFolderPath('Desktop')",
    "$programs = [Environment]::GetFolderPath('Programs')",
    'if ($desktop) { $paths += (Join-Path $desktop "$name.lnk") }',
    'if ($programs) {',
    '  $paths += (Join-Path $programs "$name.lnk")',
    '  $paths += (Join-Path (Join-Path $programs $name) "$name.lnk")',
    '}',
    'foreach ($p in $paths) {',
    '  if ($p -and (Test-Path -LiteralPath $p)) {',
    "    if ($p.EndsWith('.lnk', [StringComparison]::OrdinalIgnoreCase)) {",
    '      try { (Get-Item -LiteralPath $p).LastWriteTime = Get-Date } catch {}',
    '    }',
    '    [FusionBambuShellNotify]::SHChangeNotifyPath(0x00002000, 0x0005, $p, [IntPtr]::Zero)',
    '  }',
    '}',
    '[FusionBambuShellNotify]::SHChangeNotify(0x08000000, 0x0000, [IntPtr]::Zero, [IntPtr]::Zero)',
  ].join('\n')
  try {
    spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psScript], {
      env: { ...process.env, FB_ICON_EXE: exePath, FB_PRODUCT_NAME: productName },
      stdio: 'ignore',
    })
  } catch {
    // 刷新图标缓存属于尽力而为，不阻断部署。
  }
}

function writeDevConfig() {
  const iconsDir = ensureDevIcons()
  // 用绝对路径，避免 tauri 合并 --config 时对相对路径的解析基准产生歧义。
  const icon = ['32x32.png', '128x128.png', '128x128@2x.png', 'icon.icns', 'icon.ico']
    .map((name) => join(iconsDir, name))
  const configPath = join(tmpdir(), 'fusionbambu-tauri-dev.json')
  writeFileSync(configPath, JSON.stringify({
    productName,
    identifier: 'dev.fusionbambu.desktop.dev',
    mainBinaryName: productName,
    bundle: { icon },
  }))
  return configPath
}

function deployWindows(configPath) {
  const localAppData = process.env.LOCALAPPDATA
  if (!localAppData) fail('没有 LOCALAPPDATA')
  const dest = join(localAppData, productName)
  const bundleDir = join(desktopDir, 'src-tauri', 'target', 'release', 'bundle', 'nsis')

  rmSync(bundleDir, { recursive: true, force: true })
  run('npx', ['tauri', 'build', '--bundles', 'nsis', '--config', configPath], desktopDir)

  const candidates = readdirSync(bundleDir).filter((name) => name.endsWith('-setup.exe'))
  const preferred = candidates.filter((name) => name.startsWith(`${productName}_`))
  const list = preferred.length ? preferred : candidates
  const setup = list
    .map((name) => ({ name, mtimeMs: statSync(join(bundleDir, name)).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)[0]?.name
  if (!setup) fail(`没有在 ${bundleDir} 找到安装包`)
  console.log(`正在安装 ${setup}`)

  spawnSync('taskkill', ['/F', '/IM', `${productName}.exe`], { stdio: 'ignore' })
  for (let attempt = 0; attempt < 8; attempt += 1) {
    try {
      rmSync(dest, { recursive: true, force: true })
      break
    } catch (error) {
      if (attempt === 7) fail(`关不掉正在运行的 ${productName}，目录仍被占用: ${error.message}`)
      spawnSync('taskkill', ['/F', '/IM', `${productName}.exe`], { stdio: 'ignore' })
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400)
    }
  }
  const setupPath = join(bundleDir, setup)
  const installed = spawnSync(`"${setupPath}" /S /D=${dest}`, { stdio: 'inherit', shell: true })
  if (installed.status !== 0) fail(`安装包退出 ${installed.status ?? 1}`)

  const exe = join(dest, `${productName}.exe`)
  if (!existsSync(exe)) fail(`安装后没有找到 ${exe}`)
  refreshWindowsIconCache(exe)
  return exe
}

function deployMacos(configPath) {
  const dest = join(homedir(), 'Applications', `${productName}.app`)
  const bundleDir = join(desktopDir, 'src-tauri', 'target', 'release', 'bundle', 'macos')

  rmSync(bundleDir, { recursive: true, force: true })
  run('npx', ['tauri', 'build', '--bundles', 'app', '--config', configPath], desktopDir)

  const candidates = readdirSync(bundleDir).filter((name) => name.endsWith('.app'))
  const preferred = candidates.find((name) => name === `${productName}.app`)
  const app = preferred || candidates
    .map((name) => ({ name, mtimeMs: statSync(join(bundleDir, name)).mtimeMs }))
    .sort((a, b) => b.mtimeMs - a.mtimeMs)[0]?.name
  if (!app) fail(`没有在 ${bundleDir} 找到 .app`)

  spawnSync('pkill', ['-x', productName], { stdio: 'ignore' })
  rmSync(dest, { recursive: true, force: true })
  run('ditto', [join(bundleDir, app), dest], desktopDir)

  const binary = join(dest, 'Contents', 'MacOS', productName)
  if (!existsSync(binary)) fail(`部署后没有找到 ${binary}`)
  return binary
}

const platform = process.platform
if (platform !== 'win32' && platform !== 'darwin') {
  fail(`开发版部署只支持 Windows 与 macOS，当前平台是 ${platform}`)
}

const configPath = writeDevConfig()
const target = platform === 'win32' ? deployWindows(configPath) : deployMacos(configPath)
console.log(target)
