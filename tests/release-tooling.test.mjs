import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';

const fixture = fileURLToPath(new URL('./release-tooling.test.ps1', import.meta.url));
test('release pipeline freezes both workspace installs before their builds', () => {
  const release = readFileSync(new URL('../scripts/release.ps1', import.meta.url), 'utf8');
  const installs = [...release.matchAll(/\{\s*bun install([^}]*)\}/g)];
  assert.equal(installs.length, 2, 'Both app workspaces need a frozen install');
  for (const match of installs) assert.equal(match[1].trim(), '--frozen-lockfile');
  assert.match(release, /Installing frontend dependencies[^\n]+--frozen-lockfile[\s\S]*?Building Oryvia/);
  assert.match(release, /Push-Location installer-app\s+try\s*\{\s*Invoke-Step "Installing installer dependencies" \{ bun install --frozen-lockfile \}\s*Invoke-Step "Building custom installer"/);
});

test('installer Bun workspace name matches both package manifests', () => {
  const read = name => readFileSync(new URL(`../installer-app/${name}`, import.meta.url), 'utf8');
  const manifest = JSON.parse(read('package.json'));
  const npmLock = JSON.parse(read('package-lock.json'));
  const workspace = read('bun.lock').match(/"workspaces":\s*\{\s*"":\s*\{\s*"name":\s*"([^"]+)"/);
  assert.ok(workspace, 'Bun root workspace must be present');
  assert.equal(workspace[1], manifest.name);
  assert.equal(npmLock.name, manifest.name);
  assert.equal(npmLock.packages[''].name, manifest.name);
});

for (const shell of ['powershell.exe', 'pwsh.exe']) {
  const available = process.platform === 'win32' && spawnSync(shell, ['-NoProfile', '-Command', '$PSVersionTable.PSVersion.ToString()'], { windowsHide: true }).status === 0;
  for (const mode of ['Packaging', 'DryRun', 'Manifest']) {
    test(`${shell}: release tooling ${mode} behavior in isolated fixtures`, { skip: !available, timeout: 65000 }, () => {
      const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', fixture, '-Mode', mode], {
        encoding: 'utf8', windowsHide: true, timeout: 60000,
      });
      assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}\n${result.error ?? ''}`);
      assert.match(result.stdout, /PASS:/);
    });
  }
}
