// Token Launch Radar — entrypoint (Node 22, standard library only).
//
// Reads the sealed snapshot, scores the board with lib/model.ts, and writes
// everything the gate reads into /output:
//
//   board.json     the 200 ranked rows (the gate's board_file check)
//   data.js        the dashboard's data, window.TOKEN_RADAR
//   dashboard/     the page, copied from this repository
//   screenshots/   the three screenshots, copied from this repository
//   dossier.json   the judge's dossier, built by vendor/makefun-board.ts
//
// The run is deterministic: same snapshot in, same bytes out. Run it as:
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input ../input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildBoard, dataScript, parseSnapshot } from './lib/model.ts';
import { buildDossier } from './vendor/makefun-board.ts';

const REPO_ROOT = fileURLToPath(new URL('.', import.meta.url));
const TEXT_MAX_BYTES = 65_536;
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

function fail(message: string): never {
  process.stderr.write(`token-radar: ${message}\n`);
  process.exit(1);
}

/** The value after --name, or the fallback when the flag is absent. */
function flag(name: string, fallback: string): string {
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === `--${name}` && i + 1 < argv.length) return argv[i + 1]!;
    if (argv[i]!.startsWith(`--${name}=`)) return argv[i]!.slice(name.length + 3);
  }
  return fallback;
}

function main(): void {
  const inputArg = flag('input', '/input');
  const snapshotPath = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
  if (!existsSync(snapshotPath)) {
    fail(`no snapshot at ${snapshotPath}: pass --input <snapshot.json|directory>`);
  }
  const outDir = flag('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

  const snapshot = parseSnapshot(readFileSync(snapshotPath, 'utf8'));
  const { board, payload } = buildBoard(snapshot);
  const issue = boardIssue(board, snapshot);
  if (issue !== null) fail(`the model wrote a board the gate refuses: ${issue}`);

  mkdirSync(outDir, { recursive: true });
  writeFileSync(join(outDir, 'board.json'), `${JSON.stringify({ rows: board })}\n`);
  writeFileSync(join(outDir, 'data.js'), dataScript(payload));

  // Copy a directory of plain files, skipping dot-names, and report what moved.
  const copyDir = (from: string, to: string): string[] => {
    if (!existsSync(from)) return [];
    mkdirSync(to, { recursive: true });
    const moved: string[] = [];
    for (const name of readdirSync(from).sort()) {
      if (name.startsWith('.')) continue;
      const src = join(from, name);
      if (!statSync(src).isFile()) continue;
      copyFileSync(src, join(to, name));
      moved.push(name);
    }
    return moved;
  };

  const dashFiles = copyDir(join(REPO_ROOT, 'dashboard'), join(outDir, 'dashboard'));
  if (!dashFiles.includes('index.html')) fail('dashboard/ holds no index.html');
  if (!dashFiles.some((f) => f.endsWith('.css'))) fail('dashboard/ holds no .css file');
  if (!dashFiles.some((f) => f.endsWith('.js'))) fail('dashboard/ holds no .js file');

  const shots = copyDir(join(REPO_ROOT, 'screenshots'), join(outDir, 'screenshots'));
  if (shots.length < 3) {
    fail(`screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view`);
  }
  for (const name of shots) {
    if (!IMAGE_NAME.test(name)) fail(`screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters`);
  }

  // The dossier is written last: the scorer rebuilds it from this /output
  // and compares bytes, so it must be built from the files just written.
  writeFileSync(
    join(outDir, 'dossier.json'),
    buildDossier(outDir, {
      text_max_bytes: TEXT_MAX_BYTES,
      screenshots: { max: 4, max_bytes: 524_288 },
      dashboard: { max_files: 400, max_bytes: 4_194_304 },
    }),
  );

  const watchlistRows = board.filter((r) => r.scope === 'watchlist').length;
  const belowFloorRows = board.filter((r) => r.scope === 'off-list').length;
  const tailRows = board.filter((r) => r.scope === 'versioned-tail').length;
  process.stdout.write(
    `token-radar: ${snapshot.protocols.length} protocols in the snapshot, ${snapshot.watchlist.length} on the watchlist\n` +
      `token-radar: board ${board.length} rows (${watchlistRows} watchlist, ${belowFloorRows} off the watchlist, ${tailRows} versioned tail), ` +
      `comparable multiple ${payload.multiple.toFixed(4)} from ${payload.multiple_n} protocols\n` +
      `token-radar: wrote ${join(outDir, 'board.json')}, ${join(outDir, 'data.js')}, ` +
      `${join(outDir, 'dashboard')} (${dashFiles.length} files), ${join(outDir, 'screenshots')} (${shots.length} images) and ${join(outDir, 'dossier.json')}\n`,
  );
}

main();
