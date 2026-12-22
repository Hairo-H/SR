import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';

const csc =
  process.env.CSC_PATH ||
  path.join(process.env.WINDIR || 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe');
if (!existsSync(csc)) {
  console.error(`Cannot find the .NET Framework C# compiler at ${csc}. Set CSC_PATH to csc.exe.`);
  process.exit(1);
}

const outDir = path.resolve('native/bin');
mkdirSync(outDir, { recursive: true });
const exe = path.join(outDir, 'MouseRelay.exe');
const result = spawnSync(
  csc,
  ['/nologo', '/optimize+', '/target:exe', `/out:${exe}`, path.resolve('native/MouseRelay/Program.cs')],
  { stdio: 'inherit' },
);
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
console.log(`Built ${path.relative(process.cwd(), exe)}`);
