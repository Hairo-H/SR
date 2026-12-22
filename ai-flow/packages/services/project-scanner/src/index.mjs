import { existsSync } from 'node:fs';
import path from 'node:path';

/** Conservative, host-independent project facts; adapters may add richer host context. */
export function scanProject(root) {
  const has = (file) => existsSync(path.join(root, file));
  return { root, markers: { git: has('.git'), node: has('package.json'), maven: has('pom.xml'), gradle: has('build.gradle') || has('build.gradle.kts'), python: has('pyproject.toml'), go: has('go.mod') } };
}
