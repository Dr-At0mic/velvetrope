/**
 * Builds one self-contained program for the system it runs on: node scripts/build.js
 * It puts the bundled code and page inside a copy of the running Node.js, so users
 * need nothing else. The two tools are fetched by npx at fixed versions and are
 * needed only here; the program itself has no dependencies.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url)), win = process.platform === 'win32';
process.chdir(root);
const { version } = JSON.parse(readFileSync('package.json', 'utf8'));
const name = `velvetrope-${version}-${win ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform}-${process.arch}${win ? '.exe' : ''}`;
const work = join('dist', `work-${process.platform}`), out = join('dist', name);
rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true });
const run = (cmd, args, shell = false) => execFileSync(cmd, args, { stdio: ['ignore', 'inherit', 'inherit'], shell });
const npx = (...a) => run('npx', ['--yes', ...a], win);

npx('esbuild@0.28.2', 'bin/velvetrope.js', '--bundle', '--platform=node', '--target=node24', '--format=cjs', '--log-level=warning', '--log-override:empty-import-meta=silent', `--outfile=${join(work, 'app.cjs')}`);
writeFileSync(join(work, 'sea.json'), JSON.stringify({
  main: join(work, 'app.cjs'), output: join(work, 'app.blob'), disableExperimentalSEAWarning: true,
  assets: { './ui/index.html': 'src/ui/index.html', './model.full.json': 'src/model.full.json', './model.rules.json': 'src/model.rules.json', '../package.json': 'package.json' },
}));
run(process.execPath, ['--experimental-sea-config', join(work, 'sea.json')]);
copyFileSync(process.execPath, out); chmodSync(out, 0o755);
npx('postject@1.0.0-alpha.6', out, 'NODE_SEA_BLOB', join(work, 'app.blob'), '--sentinel-fuse', 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2');
rmSync(work, { recursive: true, force: true });

const said = execFileSync(join(root, out), ['--version'], { encoding: 'utf8' }).trim();
if (said !== version) throw new Error(`The built program answered "${said}" instead of ${version}.`);
// The program contains Node.js, so both licenses go with it.
const node = dirname(process.execPath), license = [join(node, 'LICENSE'), join(node, '..', 'LICENSE'), join(node, '..', 'share', 'doc', 'nodejs', 'LICENSE')].find((f) => existsSync(f) && /Node\.js is licensed/.test(readFileSync(f, 'utf8')));
if (!license) throw new Error('The Node.js license file was not found next to this Node.js.');
copyFileSync(license, join('dist', 'NODE-LICENSE.txt')); copyFileSync('LICENSE', join('dist', 'LICENSE.txt'));
const file = readFileSync(out);
writeFileSync(`${out}.sha256`, `${createHash('sha256').update(file).digest('hex')}  ${name}\n`);
console.log(`${out} (${(file.length / 1e6).toFixed(0)} MB) works.`);
