// Build la librairie `virtual-gamepad` (dossier sibling ../virtual-gamepad, dépendance file:) si elle est
// présente, pour que node_modules/virtual-gamepad/dist existe avant les tests et le build de vaelorn.
// Sans le sibling (ex. dépendance passée sur npm), ce script ne fait rien.
import { execSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const libDir = fileURLToPath(new URL('../../virtual-gamepad/', import.meta.url)); // scripts/ -> vaelorn/ -> sibling
if (!existsSync(`${libDir}package.json`)) {
  console.log('[build-lib] ../virtual-gamepad absent : la dépendance vient d\'ailleurs (npm), rien à builder.');
  process.exit(0);
}
console.log('[build-lib] build de ../virtual-gamepad …');
execSync('npm run build', { cwd: libDir, stdio: 'inherit' });
