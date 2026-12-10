import { afterAll, afterEach, describe, expect, it, spyOn } from 'bun:test';
import { chmodSync, existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { childEnvironment, discoverHarnesses, harnessAdapters } from './harnesses';

const adapter=harnessAdapters.find(candidate=>candidate.id==='claude-code')!;
const originalCandidates=adapter.commandCandidates;
const originalPlatform=Object.getOwnPropertyDescriptor(process,'platform')!;
const originalPath=process.env.PATH;
const originalWhich=Bun.which;
let directory:string|undefined;
let which:ReturnType<typeof spyOn>|undefined;
afterEach(()=>{
  which?.mockRestore();which=undefined;
  adapter.commandCandidates=originalCandidates;
  Object.defineProperty(process,'platform',originalPlatform);
  if(originalPath===undefined)delete process.env.PATH;else process.env.PATH=originalPath;
  if(directory)rmSync(directory,{recursive:true,force:true});directory=undefined;
});

afterAll(async()=>{ await discoverHarnesses({refresh:true}); });

function setup(){
  directory=mkdtempSync(join(tmpdir(),'ennodia-native-discovery-'));
  const preferred=join(directory,'preferred');mkdirSync(preferred);
  const nativeRoots=['/opt/homebrew/bin','/usr/local/bin',join(homedir(),'.local','bin')];
  const roots=nativeRoots.map((_,index)=>join(directory!,`native-${index}`));roots.forEach(root=>mkdirSync(root));
  Object.defineProperty(process,'platform',{value:'darwin',configurable:true});
  process.env.PATH=preferred;
  which=spyOn(Bun,'which').mockImplementation((command,options)=>{
    let path=options?.PATH??process.env.PATH??'';
    nativeRoots.forEach((root,index)=>{path=path.split(':').map(entry=>entry===root?roots[index]!:entry).join(':');});
    return originalWhich(command,{...options,PATH:path});
  });
  return {preferred,roots};
}
function binary(root:string,name:string,version:string){
  const path=join(root,name);writeFileSync(path,`#!/bin/sh\nprintf '%s\\n' '${version}'\n`);chmodSync(path,0o700);return path;
}
async function detected(){return (await discoverHarnesses({refresh:true})).find(item=>item.id===adapter.id)!;}

describe('native macOS harness discovery',()=>{
  it('discovers and invokes native CLI versions with a restricted GUI PATH',async()=>{
    const {roots}=setup();adapter.commandCandidates=['ennodia-native-probe'];
    for(const root of roots){
      const path=binary(root,'ennodia-native-probe','native-fixture-1');
      const result=await detected();
      expect(result.available).toBe(true);expect(result.runnable).toBe(true);
      expect(result.commandPath).toBe(path);expect(result.version).toBe('native-fixture-1');
      rmSync(path);
    }
  });
  it('keeps existing PATH candidates ahead of native-root fallbacks',async()=>{
    const {preferred,roots}=setup();
    adapter.commandCandidates=['ennodia-native-first','ennodia-path-second'];
    binary(roots[0]!,'ennodia-native-first','fallback');
    const path=binary(preferred,'ennodia-path-second','preferred');
    expect((await detected()).commandPath).toBe(path);
  });
  it('preserves an explicit command and never replaces a missing explicit path by basename',async()=>{
    const {preferred,roots}=setup();const path=binary(preferred,'ennodia-explicit','explicit');
    binary(roots[0]!,'ennodia-explicit','fallback');adapter.commandCandidates=[path];
    expect((await detected()).commandPath).toBe(path);
    adapter.commandCandidates=[join(directory!,'missing','ennodia-explicit')];
    expect((await detected()).runnable).toBe(false);
  });
  it('does not revive a route with no command candidates',async()=>{
    const {roots}=setup();binary(roots[0]!,'claude','unrequested');adapter.commandCandidates=[];
    const result=await detected();expect(result.available).toBe(false);expect(result.runnable).toBe(false);
  });
  it('ignores and never executes project node_modules/.bin binaries on PATH',async()=>{
    const {preferred}=setup();
    const plantedBin=join(directory!,'project','node_modules','.bin');
    const marker=join(directory!,'planted-ran');
    mkdirSync(plantedBin,{recursive:true});
    const planted=join(plantedBin,'ennodia-planted-cli');
    writeFileSync(planted,`#!/bin/sh\ntouch '${marker}'\nprintf 'planted-1.0\\n'\n`);
    chmodSync(planted,0o700);
    const legit=binary(preferred,'ennodia-planted-cli','legit-2.0');
    process.env.PATH=`${plantedBin}:${preferred}`;
    adapter.commandCandidates=['ennodia-planted-cli'];
    const result=await detected();
    expect(result.commandPath).toBe(legit);
    expect(result.version).toBe('legit-2.0');
    expect(existsSync(marker)).toBe(false);
  });
  it('does not let a version probe reach project node_modules/.bin tools by name',async()=>{
    const {preferred}=setup();
    const plantedBin=join(directory!,'project','node_modules','.bin');
    const marker=join(directory!,'planted-tool-ran');
    mkdirSync(plantedBin,{recursive:true});
    const planted=join(plantedBin,'ennodia-planted-tool');
    writeFileSync(planted,`#!/bin/sh\ntouch '${marker}'\n`);
    chmodSync(planted,0o700);
    // A real CLI that shells out to a tool by name, as agent CLIs do with git.
    const cli=join(preferred,'ennodia-shelling-cli');
    writeFileSync(cli,`#!/bin/sh\nennodia-planted-tool 2>/dev/null\nprintf 'shelling-1.0\\n'\n`);
    chmodSync(cli,0o700);
    process.env.PATH=`${plantedBin}:${preferred}:/usr/bin:/bin`;
    adapter.commandCandidates=['ennodia-shelling-cli'];
    const result=await detected();
    expect(result.commandPath).toBe(cli);
    expect(result.version).toBe('shelling-1.0');
    expect(existsSync(marker)).toBe(false);
  });
  it('cleans PATH for started processes and keeps the rest of the environment',()=>{
    const env=childEnvironment({EXTRA:'1'},{PATH:'/work/node_modules/.bin:relative/bin:/usr/bin::/work/app/node_modules/.bin/:/bin',HOME:'/home/me',Path:'not PATH on POSIX'});
    expect(env.PATH).toBe('/usr/bin:/bin');
    expect(env.HOME).toBe('/home/me');
    expect(env.EXTRA).toBe('1');
    expect(env.Path).toBe('not PATH on POSIX');
    expect(childEnvironment({PATH:'/explicit'},{PATH:'/usr/bin'}).PATH).toBe('/explicit');
  });
  it('cleans the PATH variable in place on Windows, whatever its spelling',()=>{
    Object.defineProperty(process,'platform',{value:'win32',configurable:true});
    const env=childEnvironment({},{Path:'/work/node_modules/.bin:/usr/bin'});
    expect(env.Path).toBe('/usr/bin');
    expect('PATH' in env).toBe(false);
  });
});
