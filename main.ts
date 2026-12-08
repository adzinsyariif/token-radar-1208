// Token Radar: a launch radar for protocols that record no token yet.
//
// The program reads the sealed DefiLlama snapshot (default /input, or
// --input <snapshot.json|directory>), scores every genuine pre-token
// protocol with the model in lib/model.ts, and writes the ranked board to
// /output/board.json (or MAKEFUN_OUTPUT_DIR / --output outside the grader),
// the dashboard's data to /output/data.js, and copies this repository's
// dashboard/ and screenshots/ into /output. Last it writes
// /output/dossier.json with the dossier builder in lib/dossier.ts.
//
// Every path the program reads from this repository is resolved against
// the script's own directory, never the working directory, so it runs the
// same from any folder. The run is deterministic: the same snapshot always
// writes the same bytes.
//
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts --input <kit>/input/snapshot.json

import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { boardIssue, buildRadar, parseSnapshot, type ScoredRow } from './lib/model.ts';
import { buildDossier } from './lib/dossier.ts';

const here = fileURLToPath(new URL('.', import.meta.url));

const TEXT_MAX_BYTES = 65_536;
const SCREENSHOT_CAPS = { max: 4, max_bytes: 524_288 };
const IMAGE_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;

/** --name <value> out of the arguments, or the fallback. */
function arg(name: string, fallback: string): string {
  const at = process.argv.indexOf(`--${name}`);
  if (at >= 0 && at + 1 < process.argv.length) return process.argv[at + 1]!;
  const withEquals = process.argv.find((a) => a.startsWith(`--${name}=`));
  return withEquals === undefined ? fallback : withEquals.slice(name.length + 3);
}

const inputArg = arg('input', '/input');
const inputFile = inputArg.endsWith('.json') ? inputArg : join(inputArg, 'snapshot.json');
if (!existsSync(inputFile)) {
  process.stderr.write(`token radar: no snapshot at ${inputFile}: pass --input <snapshot.json|directory> or mount the sealed /input\n`);
  process.exit(2);
}
const out = arg('output', process.env.MAKEFUN_OUTPUT_DIR ?? '/output');

const snapshot = parseSnapshot(readFileSync(inputFile, 'utf8'));
const radar = buildRadar(snapshot);
const issue = boardIssue(radar.rows, snapshot);
if (issue !== null) {
  process.stderr.write(`token radar: the model wrote a board the gate refuses: ${issue}\n`);
  process.exit(1);
}

mkdirSync(out, { recursive: true });

/** One board row, in the shape board.json carries. */
function boardRow(r: ScoredRow): Record<string, unknown> {
  return {
    slug: r.slug,
    name: r.name,
    rank: r.rank,
    implied_value_usd: r.implied_value_usd,
    farm_steps: r.farm_steps,
  };
}

writeFileSync(
  join(out, 'board.json'),
  `${JSON.stringify({
    as_of: radar.as_of,
    floor_usd: radar.floor_usd,
    model:
      'implied value = TVL x category median mcap/TVL of token-bearing protocols x growth x maturity x breadth; ' +
      'growth from the 7-day TVL change clamped to [-30%, +60%] at half weight, maturity up to +25% for two years ' +
      'tracked with no token recorded, breadth +2% per extra chain up to +8%.',
    rows: radar.rows.map(boardRow),
  })}\n`,
);

/** The dashboard's data, as a script the page loads beside itself. */
function dataScript(): string {
  const payload = {
    as_of: radar.as_of,
    floor_usd: radar.floor_usd,
    watchlist_size: radar.watchlist_size,
    candidates: radar.candidates,
    token_bearing: radar.token_bearing,
    excluded_products: radar.excluded_products,
    total_implied_usd: radar.total_implied_usd,
    overall_multiple: radar.overall_multiple,
    multiples: radar.multiples,
    rows: radar.rows.map((r) => ({
      slug: r.slug,
      name: r.name,
      category: r.category,
      chains: r.chains,
      tvl_usd: r.tvl_usd,
      change_7d: r.change_7d,
      age_days: r.age_days,
      watchlist: r.watchlist,
      multiple: r.multiple,
      growth_factor: r.growth_factor,
      maturity_factor: r.maturity_factor,
      breadth_factor: r.breadth_factor,
      implied_value_usd: r.implied_value_usd,
      rank: r.rank,
      farm_steps: r.farm_steps,
    })),
  };
  return `window.RADAR = ${JSON.stringify(payload)};\n`;
}

writeFileSync(join(out, 'data.js'), dataScript());

/** Copy one directory's regular files into `to`, skipping dot-names. */
function copyFiles(from: string, to: string): string[] {
  if (!existsSync(from)) return [];
  mkdirSync(to, { recursive: true });
  const copied: string[] = [];
  for (const name of readdirSync(from)) {
    if (name.startsWith('.')) continue;
    const path = join(from, name);
    if (!statSync(path).isFile()) continue;
    copyFileSync(path, join(to, name));
    copied.push(name);
  }
  return copied;
}

const dashFiles = copyFiles(join(here, 'dashboard'), join(out, 'dashboard'));

// The gate refuses any http:// or https:// address in an HTML attribute,
// a <style> body, a CSS file or a JavaScript import: refuse here first,
// with the file named, rather than handing in a board the scorer rejects.
for (const name of dashFiles) {
  const text = readFileSync(join(out, 'dashboard', name), 'utf8');
  const hit = /<[^>]+(?:href|src|action|poster)\s*=\s*["'][^"']*https?:\/\//i.exec(text) ??
    (/\.css$/.test(name) ? /https?:\/\//.exec(text) : null) ??
    (/\.js$/.test(name) ? /(?:from\s+['"]|import\s*\(\s*['"]|require\s*\(\s*['"])https?:\/\//.exec(text) : null);
  if (hit !== null) {
    process.stderr.write(`token radar: dashboard/${name} names a network address the gate refuses: ${hit[0].slice(0, 80)}\n`);
    process.exit(1);
  }
}
const shots = copyFiles(join(here, 'screenshots'), join(out, 'screenshots'));
if (dashFiles.length === 0) {
  process.stderr.write('token radar: dashboard/ is empty: the page is what the judge reads\n');
  process.exit(1);
}
if (shots.length < 3) {
  process.stderr.write(
    `token radar: screenshots/ holds ${shots.length} image${shots.length === 1 ? '' : 's'}: hand in 3, the board, a detail view and a filtered view\n`,
  );
  process.exit(1);
}
for (const name of shots) {
  if (!IMAGE_NAME.test(name)) {
    process.stderr.write(`token radar: screenshots/${name}: a name is letters, digits and . _ -, 1 to 128 characters\n`);
    process.exit(1);
  }
}

// The dossier is written last: the scorer rebuilds it from this /output and compares bytes.
const dossierBytes = buildDossier(out, {
  text_max_bytes: TEXT_MAX_BYTES,
  screenshots: SCREENSHOT_CAPS,
  dashboard: { max_files: 400, max_bytes: 4_194_304 },
});
if (dossierBytes.length > 1_572_864) {
  process.stderr.write(`token radar: dossier.json is ${dossierBytes.length} bytes, over the 1.5 MiB the gate allows\n`);
  process.exit(1);
}
writeFileSync(join(out, 'dossier.json'), dossierBytes);

// The board, the page data and the dossier must agree: same slugs, same
// implied values, same order. A page that shows other numbers than the
// board it hands in is a radar that disagrees with itself.
const writtenBoard = JSON.parse(readFileSync(join(out, 'board.json'), 'utf8')) as { rows: { slug: string; implied_value_usd: number }[] };
if (
  writtenBoard.rows.length !== radar.rows.length ||
  writtenBoard.rows.some((row, i) => row.slug !== radar.rows[i]!.slug || row.implied_value_usd !== radar.rows[i]!.implied_value_usd)
) {
  process.stderr.write('token radar: board.json disagrees with the ranked rows: refusing to hand in a split board\n');
  process.exit(1);
}

process.stdout.write(
  `token radar: ${snapshot.protocols.length} protocols, ${radar.watchlist_size} on the watchlist, ${radar.rows.length} rows scored ` +
    `(${radar.candidates} pre-token candidates, ${radar.token_bearing} already trading set aside, ${radar.excluded_products} wrapped or staked products excluded)\n` +
    `token radar: rank 1 is ${radar.rows[0]!.name} at $${radar.rows[0]!.implied_value_usd.toLocaleString('en-US')} implied, ` +
    `total implied $${radar.total_implied_usd.toLocaleString('en-US')}\n` +
    `token radar: wrote ${join(out, 'board.json')}, ${join(out, 'data.js')}, ${join(out, 'dashboard')} (${dashFiles.length} files), ` +
    `${join(out, 'screenshots')} (${shots.length} images) and ${join(out, 'dossier.json')}\n`,
);
