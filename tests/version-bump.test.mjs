import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');

test('version bumper updates both Cargo locks with CRLF input in an isolated fixture',()=>{
  const targetVersion='9.8.7';
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'oryvia-version-test-'));
  const inputs=['package.json','package-lock.json','src-tauri/Cargo.toml','src-tauri/Cargo.lock','src-tauri/tauri.conf.json','installer-app/package.json','installer-app/package-lock.json','installer-app/src-tauri/Cargo.toml','installer-app/src-tauri/Cargo.lock','installer-app/src-tauri/tauri.conf.json','scripts/bump-version.mjs'];
  try {
    for(const name of inputs) {
      const target=path.join(temp,name);fs.mkdirSync(path.dirname(target),{recursive:true});
      let data=fs.readFileSync(path.join(root,name),'utf8');
      if(name.endsWith('Cargo.lock'))data=data.replace(/\r?\n/g,'\r\n');
      fs.writeFileSync(target,data);
    }
    const result=spawnSync(process.execPath,[path.join(temp,'scripts/bump-version.mjs'),targetVersion],{encoding:'utf8'});
    assert.equal(result.status,0,result.stderr);
    for(const [prefix,pkg] of [['src-tauri','oryvia'],['installer-app/src-tauri','oryvia-installer']]) {
      const lock=fs.readFileSync(path.join(temp,prefix,'Cargo.lock'),'utf8');
      assert.ok(lock.includes(`name = "${pkg}"\nversion = "${targetVersion}"`));
      const before=fs.readFileSync(path.join(root,prefix,'Cargo.lock'),'utf8').replace(/\r\n/g,'\n');
      const packageVersion=new RegExp(`(\\[\\[package\\]\\]\\nname = "${pkg}"\\nversion = ")[^"]*(")`);
      assert.equal(lock,before.replace(packageVersion,`$1${targetVersion}$2`),'Cargo dependency packages must be byte-identical');
      const cargo=fs.readFileSync(path.join(temp,prefix,'Cargo.toml'),'utf8');
      assert.equal(cargo,fs.readFileSync(path.join(root,prefix,'Cargo.toml'),'utf8').replace(/^version = "[^"]*"/m,`version = "${targetVersion}"`));
    }
    for(const name of ['package.json','installer-app/package.json','src-tauri/tauri.conf.json','installer-app/src-tauri/tauri.conf.json','package-lock.json','installer-app/package-lock.json']) {
      const after=JSON.parse(fs.readFileSync(path.join(temp,name),'utf8'));
      const before=JSON.parse(fs.readFileSync(path.join(root,name),'utf8'));
      assert.equal(after.version,targetVersion,name);
      before.version=targetVersion;
      if(name.endsWith('package-lock.json')) {
        assert.equal(after.packages[''].version,targetVersion,name+' root package');
        before.packages[''].version=targetVersion;
      }
      assert.deepEqual(after,before,'Only root version metadata may change: '+name);
    }
  } finally {
    // Delete only the exact files and now-empty directories this fixture created.
    for(const name of inputs)fs.unlinkSync(path.join(temp,name));
    for(const dir of ['scripts','src-tauri','installer-app/src-tauri','installer-app'])fs.rmdirSync(path.join(temp,dir));
    fs.rmdirSync(temp);
  }
});
