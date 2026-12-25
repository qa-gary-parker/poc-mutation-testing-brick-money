// Records the walkthrough from results/ on stage.html, timed to the narration.
import { test, type Page } from '@playwright/test';
import { execFileSync, spawnSync } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
const outDir = path.join(here, 'out');
const SPEED = process.env.SPEED ?? '1.15';
const VOICE = process.env.VOICE ?? '';
// Narration clips: NARRATE renders one line (`NARRATE [-v VOICE] -s SPEED -o out.wav "line"`), NARRATE_CHECK checks them all.
// The hash of NARRATE_KEY_FILE joins the clip cache key, so a change to that file renders every line again.
const NARRATE = process.env.NARRATE ?? '';
const NARRATE_CHECK = process.env.NARRATE_CHECK ?? '';
const keyFile = process.env.NARRATE_KEY_FILE ?? '';
const VOICE_KEY = VOICE && keyFile && fs.existsSync(keyFile) ? `${VOICE}:${crypto.createHash('sha1').update(fs.readFileSync(keyFile)).digest('hex').slice(0, 8)}` : VOICE;
// HQ=1: 2x-DPR CDP screencast instead of recordVideo, voice chain, -14 LUFS, variable pauses, room tone
const HQ = !!process.env.HQ;
const GAP = 550;
const GAP_IN = 380; // HQ: pause within a chapter
const GAP_OUT = 1000; // HQ: pause before a new chapter
// A step whose actions outlast its narration still shows its final state this long before the next step
const HOLD = 1200;
// A line may start this many seconds late. More is silence on a still screen, so the take fails.
const MAX_LATE = 1.5;
// FAST=1: no narration, one screenshot per step in out/frames, no video
const FAST = !!process.env.FAST;
// PLAN=1: render the narration, write the predicted out/narration.tsv and out/chapters.txt, no recording
const PLAN = !!process.env.PLAN;

const read = (...p: string[]) => fs.readFileSync(path.join(root, ...p), 'utf8');
const json = (...p: string[]) => JSON.parse(read('results', ...p));

type Summary = {
  scenario: string; runs: number; infectionFlags: string; subject: { repo: string; sha: string };
  mutants: number; killed: number; timeout: number; survived: number; noCoverage: number; errors: number;
  msi: number; coveredMsi: number; mutationCodeCoverage: number;
  survivedByMutator: Record<string, number>; survivedByFile: Record<string, number>; noCoverageByFile: Record<string, number>;
};
type Mutant = { status: 'Survived' | 'NoCoverage'; mutator: string; file: string; line: number; diff: string };
type Side = { mutants: number; killed: number; survived: number; noCoverage: number };
const D = json('default', 'summary.json') as Summary;
const W = json('with-uncovered', 'summary.json') as Summary;
const MD = json('default', 'mutants.json') as Mutant[];
const MW = json('with-uncovered', 'mutants.json') as Mutant[];
const ENV = json('default', 'env.json') as Record<string, string>;
const CAND = json('upstream-candidates', 'summary.json') as { files: string[]; before: Side; after: Side };
const TEST_TXT = read('results', 'default', 'test.txt');
const CON_D = read('results', 'default', 'infection-1.txt');
const CON_W = read('results', 'with-uncovered', 'infection-1.txt');
const CONFIG = read('config', 'infection.json5');
const MEASURE = read('scripts', 'measure.sh');
const CAND_TEST = read('upstream-candidates', 'CandidateTest.php');
const README = read('README.md');

const pct2 = (n: number, d: number) => Math.round((10000 * n) / d) / 100;
const only = <T>(xs: T[], what: string) => { if (xs.length !== 1) throw new Error(`${xs.length} matches for ${what}`); return xs[0]; };
const short = (f: string) => path.basename(f, '.php');
const num = (n: number) => n.toLocaleString('en-US');
const fx = (n: number, digits = 2) => n.toFixed(digits);

// The tiles: one square per mutant of the --with-uncovered run, killed, then survived, then no coverage
const TILE_COLS = 94;
const tileMarks = (show: { K?: string; S?: string; N?: string }) =>
  'K'.repeat(W.killed).replace(/K/g, show.K ?? 'K') + 'S'.repeat(W.survived).replace(/S/g, show.S ?? 'S') + 'N'.repeat(W.noCoverage).replace(/N/g, show.N ?? 'N');

// The console block after "N mutations were generated:", trimmed of its indent and blank lines
const metrics = (con: string) => {
  const from = con.indexOf('mutations were generated:');
  const start = con.lastIndexOf('\n', from) + 1;
  return con.slice(start, con.indexOf('Please note', from)).split('\n').map((l) => l.trim()).filter(Boolean);
};
const MET_D = metrics(CON_D);
const MET_W = metrics(CON_W);

// The lines of a mutant's diff around its change: [sign, code] with the common indent removed
const hunk = (m: Mutant, before: number, after: number) => {
  const ls = m.diff.split('\n').filter((l) => l !== '@@ @@');
  const first = ls.findIndex((l) => l.startsWith('-'));
  const last = ls.findLastIndex((l) => l.startsWith('+'));
  const part = ls.slice(first - before, last + after + 1).map((l) => [l[0] === ' ' ? ' ' : l[0], l.slice(1)] as const);
  const indent = Math.min(...part.map(([, c]) => c.length - c.trimStart().length));
  return part.map(([s, c]) => [s, c.slice(indent)] as const);
};
const showHunk = async (S: Stage, id: string, m: Mutant, before: number, after: number) => {
  for (const [s, c] of hunk(m, before, after)) await S('code', id, `${s} ${c}`, s === '-' ? 'del' : s === '+' ? 'ins' : 'o');
};

const THROW = only(MW.filter((m) => m.file === 'src/Context/CashContext.php' && m.status === 'NoCoverage'), 'CashContext no-coverage mutant');
const FAST_IF = only(MW.filter((m) => m.file === THROW.file && m.line === 47), 'applyTo step === 1 mutant');
const FAST_RETURN = only(MW.filter((m) => m.file === THROW.file && m.line === 48), 'applyTo early return mutant');
const UNKNOWN = 'src/Exception/UnknownCurrencyException.php';
const DROP = only(MW.filter((m) => m.file === UNKNOWN && m.line === 34 && m.diff.includes("+        return new self($currencyCode . '.');")), 'unknownCurrencyCode operand removal');
const SWAP = only(MW.filter((m) => m.file === UNKNOWN && m.line === 34 && m.diff.includes("+        return new self($currencyCode . 'Unknown currency code: ' . '.');")), 'unknownCurrencyCode swap');
const NOCOV_FILES = Object.entries(W.noCoverageByFile);
const TOP_NOCOV = NOCOV_FILES.slice(0, 5);
const REST_NOCOV = NOCOV_FILES.slice(5).reduce((n, [, c]) => n + c, 0);
const TOP_MUT = Object.entries(W.survivedByMutator).slice(0, 4);
const EXCEPTIONS = TOP_NOCOV.filter(([f]) => f.startsWith('src/Exception/'));
const GAP_POINTS = Math.round((W.coveredMsi - W.msi) * 100) / 100;
const TESTS = Number(/OK \((\d+) tests, \d+ assertions\)/.exec(TEST_TXT)![1]);
const ASSERTIONS = Number(/OK \(\d+ tests, (\d+) assertions\)/.exec(TEST_TXT)![1]);
const UNDETECTED = (s: Side) => s.survived + s.noCoverage;
const CASE_LINES = /case "\$SCENARIO" in\n(?:.*\n){2}/.exec(MEASURE)![0].trimEnd();
const DIFF_LINES = /^if ! diff -q .*\n.*\nfi$/m.exec(MEASURE)![0];
const CAND_FIRST = /public function testUnknownCurrencyCodeMessage\(\): void\n {4}\{\n((?: {8}.*\n){3})/.exec(CAND_TEST)![1].split('\n').filter(Boolean).map((l) => l.trim());
const CAND_LAST = [...CAND_TEST.matchAll(/self::assert\w+\(\(new CashContext.*;/g)].map((m) => m[0]);
const CAND_TESTS = (CAND_TEST.match(/public function test\w+\(\): void/g) ?? []).length;
const MESSAGE_TESTS = (CAND_TEST.match(/expectExceptionMessage\(/g) ?? []).length;

// Every number the narration says, checked against the data before recording
const SPOKEN: [string, number, number][] = [
  ['default MSI, %', D.msi, 88.19],
  ['--with-uncovered MSI, %', W.msi, 82.98],
  ['covered MSI, default, %', D.coveredMsi, 88.19],
  ['covered MSI, --with-uncovered, %', W.coveredMsi, 88.19],
  ['no-coverage mutants', W.noCoverage, 50],
  ['gap, points', GAP_POINTS, 5.21],
  ['gap, one decimal', Math.round(GAP_POINTS * 10) / 10, 5.2],
  ['default mutation code coverage, %', D.mutationCodeCoverage, 100],
  ['--with-uncovered mutation code coverage, whole %', Math.trunc(W.mutationCodeCoverage), 94],
  ['--with-uncovered mutation code coverage, %', W.mutationCodeCoverage, 94.09],
  ['--with-uncovered MSI as printed, %', Number(/Mutation Score Indicator \(MSI\): (\d+)%/.exec(CON_W)![1]), 82],
  ['covered MSI as printed, %', Number(/Covered Code MSI: (\d+)%/.exec(CON_W)![1]), 88],
  ['default mutants', D.mutants, 796],
  ['--with-uncovered mutants', W.mutants, 846],
  ['killed, both runs', D.killed === W.killed ? W.killed : -1, 702],
  ['survived, both runs', D.survived === W.survived ? W.survived : -1, 94],
  ['default: killed / all, %', pct2(D.killed + D.timeout, D.mutants), 88.19],
  ['--with-uncovered: killed / all, %', pct2(W.killed + W.timeout, W.mutants), 82.98],
  ['--with-uncovered: killed / covered, %', pct2(W.killed + W.timeout, W.mutants - W.noCoverage), 88.19],
  ['--with-uncovered: covered / all, %', pct2(W.mutants - W.noCoverage, W.mutants), 94.09],
  ['tests', TESTS, 1060],
  ['assertions', ASSERTIONS, 2079],
  ['runs per scenario', W.runs === D.runs ? W.runs : -1, 2],
  ['files with no-coverage mutants', NOCOV_FILES.length, 15],
  ['ExchangeRateNotFoundException no coverage', W.noCoverageByFile['src/Exception/ExchangeRateNotFoundException.php'], 10],
  ['PdoProviderBuilder no coverage', W.noCoverageByFile['src/ExchangeRateProvider/Pdo/PdoProviderBuilder.php'], 8],
  ['InvalidArgumentException no coverage', W.noCoverageByFile['src/Exception/InvalidArgumentException.php'], 7],
  ['MoneyLocaleFormatter no coverage', W.noCoverageByFile['src/Formatter/MoneyLocaleFormatter.php'], 7],
  ['PdoProvider no coverage', W.noCoverageByFile['src/ExchangeRateProvider/PdoProvider.php'], 5],
  ['the other files', NOCOV_FILES.length - 5, 10],
  ['no coverage in the other files', REST_NOCOV, 13],
  ['no coverage in the database provider, its builder and the locale formatter', [1, 3, 4].reduce((n, i) => n + TOP_NOCOV[i][1], 0), 20],
  ['no coverage in the two exception classes', EXCEPTIONS.reduce((n, [, c]) => n + c, 0), 17],
  ['UnknownCurrencyException survivors', W.survivedByFile[UNKNOWN], 16],
  ['ConcatOperandRemoval survivors', W.survivedByMutator.ConcatOperandRemoval, 13],
  ['MethodCallRemoval survivors', W.survivedByMutator.MethodCallRemoval, 12],
  ['candidate tests', CAND_TESTS, 4],
  ['candidate message tests', MESSAGE_TESTS, 3],
  ['candidate files', CAND.files.length, 2],
  ['candidate run mutants', CAND.before.mutants === CAND.after.mutants ? CAND.after.mutants : -1, 34],
  ['killed before', CAND.before.killed, 14],
  ['killed after', CAND.after.killed, 31],
  ['undetected before', UNDETECTED(CAND.before), 20],
  ['undetected that die', UNDETECTED(CAND.before) - UNDETECTED(CAND.after), 17],
  ['undetected after', UNDETECTED(CAND.after), 3],
  ['survivors after', CAND.after.survived, 2],
  ['no coverage after', CAND.after.noCoverage, 1],
];
for (const [what, got, said] of SPOKEN) if (got !== said) throw new Error(`narration says ${said} for ${what}, data has ${got}`);
const key = (m: Mutant) => [m.file, m.line, m.mutator, m.diff].join('|');
const checks: [string, boolean][] = [
  ['brick/money at 93f145c, the same in both runs', D.subject.sha.startsWith('93f145c') && W.subject.sha === D.subject.sha && D.subject.repo === 'brick/money'],
  ['Infection 0.35.13, PHPUnit 11.5.58, PHP 8.3', ENV.infection === '0.35.13' && ENV.phpunit === '11.5.58' && ENV.php.startsWith('8.3.')],
  ['the only difference is --with-uncovered', D.infectionFlags === '' && W.infectionFlags === '--with-uncovered' && CASE_LINES.includes('default) FLAGS=() ;;') && CASE_LINES.includes('with-uncovered) FLAGS=(--with-uncovered) ;;')],
  ['default mutators, src only', CONFIG.includes('"@default": true') && CONFIG.includes('"directories": ["src"]')],
  ['no timeouts or errors, so MSI is killed over all', D.timeout + D.errors + W.timeout + W.errors === 0],
  ['the default run has no no-coverage mutants', D.noCoverage === 0 && MD.every((m) => m.status === 'Survived')],
  ['the counts add up', D.killed + D.survived === D.mutants && W.killed + W.survived + W.noCoverage === W.mutants],
  ['the same 94 survivors in both runs', MD.length === W.survived && MW.filter((m) => m.status === 'Survived').map(key).every((k) => MD.map(key).includes(k))],
  ['the tiles fill whole rows', W.mutants % TILE_COLS === 0],
  ['the default console prints no MSI line, 100% coverage, covered 88%', !CON_D.includes('Mutation Score Indicator') && MET_D.includes('Mutation Code Coverage: 100%') && MET_D.includes('Covered Code MSI: 88%')],
  ['the flag run prints all three', MET_W.includes('Mutation Score Indicator (MSI): 82%') && MET_W.includes('Mutation Code Coverage: 94%') && MET_W.includes('Covered Code MSI: 88%') && MET_W.includes('50 mutants were not covered by tests')],
  ['the console blocks fit in 8 lines', MET_D.length <= 8 && MET_W.length <= 8],
  ['both runs of each scenario print the same block', metrics(read('results', 'default', 'infection-2.txt')).join() === MET_D.join() && metrics(read('results', 'with-uncovered', 'infection-2.txt')).join() === MET_W.join()],
  ['the throw mutant: Throw_ on line 38, step < 1', THROW.mutator === 'Throw_' && THROW.line === 38 && THROW.diff.includes('if ($step < 1) {') && THROW.diff.includes('-            throw InvalidArgumentException::invalidStep($step);')],
  ['the no-coverage mutant left after the candidates is that throw', W.noCoverageByFile['src/Context/CashContext.php'] === 1 && CAND.files.includes('src/Context/CashContext.php')],
  ['the two survivors left are in applyTo: the early return removed, and step === 2 for step === 1', FAST_RETURN.mutator === 'ReturnRemoval' && FAST_RETURN.status === 'Survived' && FAST_IF.status === 'Survived' && FAST_IF.diff.includes('+        if ($this->step === 2) {') && MW.filter((m) => m.file === THROW.file && m.status === 'Survived').length === CAND.after.survived + 1],
  ['the README says which survivor is equivalent and which needs a step 2 test', README.includes('Line 48, an equivalent mutant') && README.includes('Line 47, not equivalent')],
  ['the MSI comes from the JSON log', MEASURE.includes('msi: $s.msi') && MEASURE.includes('infection-log.json > "$OUT/run-$i.json"')],
  ['two of the top five files are exception classes, rows 1 and 3', EXCEPTIONS.length === 2 && [0, 2].every((i) => TOP_NOCOV[i][0].startsWith('src/Exception/'))],
  ['rows 2, 4 and 5: the builder, the formatter, the PDO provider', [1, 3, 4].map((i) => short(TOP_NOCOV[i][0])).join() === 'PdoProviderBuilder,MoneyLocaleFormatter,PdoProvider'],
  ['UnknownCurrencyException survivors are concat changes and the constructor call', MW.filter((m) => m.file === UNKNOWN).every((m) => ['Concat', 'ConcatOperandRemoval', 'MethodCallRemoval'].includes(m.mutator))],
  ['the candidates target the two files', CAND.files.join() === 'src/Exception/UnknownCurrencyException.php,src/Context/CashContext.php'],
  ['the candidates pass on the pinned commit', README.includes('They pass on the pinned commit.')],
  ['each run done twice with the same mutants', README.includes('Each run ran twice. Both runs gave the same counts and the same mutants (compared by file, line, mutator and diff).')],
  ['no test or assertion edited', README.includes('no test file or assertion was edited')],
];
for (const [what, ok] of checks) if (!ok) throw new Error(`narration says: ${what}`);

function speech(text: string) {
  if (FAST) return { wav: '', seconds: 0.3 };
  const dir = path.join(outDir, 'audio');
  fs.mkdirSync(dir, { recursive: true });
  const wav = path.join(dir, crypto.createHash('sha1').update(VOICE_KEY + SPEED + text).digest('hex').slice(0, 12) + '.wav');
  if (!fs.existsSync(wav)) {
    if (!NARRATE) throw new Error(`no clip for "${text}" and no NARRATE command`);
    execFileSync(NARRATE, [...(VOICE ? ['-v', VOICE] : []), '-s', SPEED, '-o', wav, text]);
  }
  const seconds = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', wav], { encoding: 'utf8' }));
  return { wav, seconds };
}

type Stage = (fn: string, ...args: unknown[]) => Promise<void>;
// until(f): wait until f of the step's line has been spoken, so a second change lands mid-line
type Step = { ch?: string; cap: string; say: string; act?: (S: Stage, until: (f: number) => Promise<void>) => Promise<unknown> };

const li = (text: string, note = '', cls = '') => `<li><b${cls ? ` class="${cls}"` : ''}>›</b>${text}${note ? `<span>${note}</span>` : ''}</li>`;
const change = (n: number, text: string, note: string) => `<li><b>${n}</b>${text}<span>${note}</span></li>`;
const KEY: [string, string][] = [[`${W.killed} killed`, 'pass'], [`${W.survived} survived`, 'fail'], [`${W.noCoverage} no coverage`, 'warn']];
const msiBar = (S: Stage, label: string, v: number, color: string, settled = false) => S('bar', label, v, 100, color, '%', settled, 2);

const steps: Step[] = [
  {
    ch: 'One suite, two MSI scores',
    cap: `MSI, the share of code changes the tests catch: ${fx(D.msi)}% or ${fx(W.msi)}%`,
    say: 'Infection says these PHP tests catch eighty-eight point one nine percent of code changes, or eighty-two point nine eight.',
    act: async (S, until) => {
      await S('tiles', 'One test suite, two MSI scores', `brick/money · Infection ${ENV.infection} · each square is one mutant: a small change to the code · MSI = share caught`, tileMarks({ N: '_' }), 'hero', TILE_COLS);
      await msiBar(S, 'MSI, default run', D.msi, 'pass');
      await until(0.55);
      await S('retile', tileMarks({}));
      await msiBar(S, 'MSI, --with-uncovered', W.msi, 'warn');
    },
  },
  {
    cap: `Default MSI reads higher: it skips the ${W.noCoverage} mutants in code no test runs`,
    say: 'That score is M S I. The default reads higher: it skips untested code.',
    act: async (S) => {
      await S('retile', tileMarks({ K: 'k', S: 's' }));
      await S('append', '.chart', `<div class="say"><b>default run:</b> the ${W.noCoverage} yellow mutants sit in code no test runs, and are not counted</div>`);
    },
  },
  {
    cap: 'One of the 50: the throw is gone, and no test runs this line',
    say: 'Like this line. Infection deletes the throw, so a bad step is accepted, and no test notices, because no test runs it.',
    act: async (S, until) => {
      await S('clear');
      await S('term', 'c', 'src/Context/CashContext.php', 'warn', 'big');
      await showHunk(S, 'c', THROW, 1, 1);
      await S('label', 'c', `line ${THROW.line} · ${THROW.mutator} · NoCoverage`, 'warn');
      await until(0.5);
      await S('mark', 'c', 'throw InvalidArgumentException');
    },
  },
  {
    cap: `--with-uncovered: ${D.mutants} → ${W.mutants} mutants · the ${W.noCoverage} new ones all undetected`,
    say: 'Each change like that is a mutant. One flag, with uncovered, adds fifty of them, and none is caught.',
    act: async (S, until) => {
      await S('clear');
      await S('chart', 'Mutants per run', `brick/money · ${num(TESTS)} tests, unchanged`, 'wide');
      await S('stack', 'default', [[D.killed, 'pass'], [D.survived, 'fail']], W.mutants, 'mutants', D.mutants);
      await until(0.5);
      await S('stack', '--with-uncovered', [[W.killed, 'pass'], [W.survived, 'fail'], [W.noCoverage, 'warn']], W.mutants, 'mutants', W.mutants);
      await S('key', KEY);
    },
  },
  {
    cap: `MSI: ${fx(D.msi)}% → ${fx(W.msi)}%, ${fx(GAP_POINTS)} points lower · no test changed`,
    say: 'So the same tests get an M S I five point two points lower.',
    act: async (S) => {
      await S('group', 'MSI');
      await msiBar(S, 'default', D.msi, 'pass');
      await msiBar(S, '--with-uncovered', W.msi, 'warn');
    },
  },
  {
    cap: 'Which MSI should you report?',
    say: 'So which of the two M S I scores should you report?',
    act: (S) => S('append', '.chart', '<div class="q">Which MSI should you report?</div>'),
  },
  {
    cap: `Covered Code MSI, a different score: ${fx(W.coveredMsi)}% in both runs`,
    say: 'Infection also has a different score, covered code M S I. It counts only code that a test runs. Those fifty are left out, so it reads eighty-eight point one nine in both runs.',
    act: async (S, until) => {
      await S('drop', '.q');
      await S('group', 'Covered Code MSI · only code a test runs');
      await until(0.3);
      await msiBar(S, 'default', D.coveredMsi, 'blue');
      await until(0.62);
      await msiBar(S, '--with-uncovered', W.coveredMsi, 'blue');
    },
  },
  {
    cap: 'Mutation Code Coverage: the share of mutants in code a test runs',
    say: 'On defaults, the console shows one hundred percent mutation code coverage, the share of mutants in code a test runs, and covered M S I. It has no line for M S I itself. I read that from the JSON log.',
    act: async (S, until) => {
      await S('clear');
      await S('term', 'd', 'results/default/infection-1.txt', 'pass', 'big');
      await S('code', 'd', MET_D.join('\n'));
      await until(0.2);
      await S('mark', 'd', 'Mutation Code Coverage');
      await until(0.45);
      await S('mark', 'd', 'Covered Code MSI');
      await until(0.75);
      await S('code', 'd', `infection-log.json: MSI ${fx(D.msi)}%`);
      await S('mark', 'd', 'infection-log.json');
    },
  },
  {
    cap: 'With the flag: MSI 82% · coverage 94% · covered 88%, rounded down',
    say: 'With the flag it prints all three: M S I eighty-two, coverage ninety-four, covered M S I eighty-eight. The console drops the decimals.',
    act: async (S, until) => {
      await S('clear');
      await S('term', 'w', 'results/with-uncovered/infection-1.txt', 'warn', 'big');
      await S('code', 'w', MET_W.join('\n'));
      await S('mark', 'w', 'Mutation Score Indicator');
      await until(0.35);
      await S('mark', 'w', 'Mutation Code Coverage');
      await until(0.55);
      await S('mark', 'w', 'Covered Code MSI');
    },
  },
  {
    ch: 'MSI and Covered MSI',
    cap: 'MSI = caught ÷ all mutants · Covered MSI = caught ÷ covered mutants',
    say: 'So M S I is caught mutants over all mutants. Covered M S I counts only mutants in code that a test runs.',
    act: async (S, until) => {
      await S('clear');
      await S('card', `<h1>MSI and Covered MSI</h1><ul>${li('MSI = caught ÷ all mutants')}</ul>`);
      await until(0.5);
      await S('append', '.card ul', li('Covered Code MSI = caught ÷ mutants in code a test runs', '', 'b'));
    },
  },
  {
    cap: `Default: ${D.killed} ÷ ${D.mutants} = ${fx(D.msi)}% for both`,
    say: 'On defaults, every mutant is in covered code. Of seven hundred and ninety-six mutants, the tests catch seven hundred and two. So M S I and covered M S I are both eighty-eight point one nine.',
    act: async (S, until) => {
      await S('clear');
      await S('chart', 'default run', `${D.mutants} mutants, all in code a test runs`);
      await until(0.3);
      await S('append', '.chart', `<div class="eq">MSI          ${D.killed} ÷ ${D.mutants} = <span class="g">${fx(D.msi)}%</span></div>`);
      await until(0.65);
      await S('append', '.chart', `<div class="eq">Covered MSI  ${D.killed} ÷ ${D.mutants} = <span class="b">${fx(D.coveredMsi)}%</span></div>`);
    },
  },
  {
    cap: `--with-uncovered: ${W.killed} ÷ ${W.mutants} = ${fx(W.msi)}% · covered: ${W.killed} ÷ ${W.mutants - W.noCoverage} = ${fx(W.coveredMsi)}%`,
    say: 'The flag adds fifty mutants and no catches. Seven hundred and two of eight hundred and forty-six is an M S I of eighty-two point nine eight. Covered M S I does not move.',
    act: async (S, until) => {
      await S('clear');
      await S('chart', '--with-uncovered', `${W.mutants} mutants: ${W.mutants - W.noCoverage} in code a test runs, ${W.noCoverage} in code no test runs`);
      await until(0.25);
      await S('append', '.chart', `<div class="eq">MSI          ${W.killed} ÷ ${W.mutants} = <span class="w">${fx(W.msi)}%</span></div>`);
      await until(0.72);
      await S('append', '.chart', `<div class="eq">Covered MSI  ${W.killed} ÷ ${W.mutants - W.noCoverage} = <span class="b">${fx(W.coveredMsi)}%</span></div>`);
    },
  },
  {
    cap: `Mutation Code Coverage: ${W.mutants - W.noCoverage} ÷ ${W.mutants} = ${fx(W.mutationCodeCoverage)}%`,
    say: 'With the flag, mutation code coverage is ninety-four point zero nine percent. On defaults it stays at one hundred, because only covered code gets mutants.',
    act: async (S, until) => {
      await S('append', '.chart', '<div class="say"><b>Mutation Code Coverage</b> = mutants in code a test runs ÷ all mutants</div>');
      await until(0.38);
      await S('append', '.chart', `<div class="eq">Coverage     ${W.mutants - W.noCoverage} ÷ ${W.mutants} = <span class="w">${fx(W.mutationCodeCoverage)}%</span></div>`);
      await until(0.68);
      await S('append', '.chart', `<div class="say"><b>default run:</b> only covered code gets mutants, so this is always ${D.mutationCodeCoverage}%</div>`);
    },
  },
  {
    ch: 'The setup',
    cap: `brick/money at ${D.subject.sha.slice(0, 7)} · its own suite: ${num(TESTS)} tests, ${num(ASSERTIONS)} assertions`,
    say: 'The library is brick money, open-source PHP code for handling money, at one fixed commit. Its own test suite is unchanged: one thousand and sixty tests, and two thousand and seventy-nine assertions.',
    act: async (S, until) => {
      await S('clear');
      await S('term', 't', 'results/default/test.txt', 'pass', 'big');
      await S('code', 't', TEST_TXT.trim().split('\n').filter(Boolean).slice(-3).join('\n'));
      await until(0.3);
      await S('label', 't', `brick/money @ ${D.subject.sha.slice(0, 7)}`, 'muted');
      await until(0.45);
      await S('mark', 't', `OK (${TESTS} tests`);
      await until(0.75);
      await S('code', 't', `unchanged: ${num(TESTS)} tests, ${num(ASSERTIONS)} assertions`);
      await S('mark', 't', 'unchanged:');
    },
  },
  {
    cap: `Infection ${ENV.infection} · PHPUnit ${ENV.phpunit} · PHP ${ENV.php.replace(/\.\d+$/, '')} · default mutators`,
    say: 'Infection zero point three five, with PHPUnit eleven point five and PHP eight point three. It makes its default set of changes, which it calls mutators.',
    act: async (S, until) => {
      await S('clear');
      await S('term', 'cfg', 'config/infection.json5', 'pass', 'big');
      await S('code', 'cfg', CONFIG);
      await S('label', 'cfg', `Infection ${ENV.infection} · PHPUnit ${ENV.phpunit} · PHP ${ENV.php}`, 'muted');
      await until(0.55);
      await S('mark', 'cfg', '@default');
    },
  },
  {
    cap: 'The only change: --with-uncovered · each run twice, the same mutants',
    say: 'The only difference between the two runs is that one flag. Each run was done twice, and both times gave the same mutants, compared by file, line, mutator and diff.',
    act: async (S, until) => {
      await S('clear');
      await S('term', 'm', 'scripts/measure.sh', 'pass', 'big');
      await S('code', 'm', CASE_LINES);
      await S('mark', 'm', '--with-uncovered');
      await until(0.45);
      await S('label', 'm', `${W.runs} runs per scenario · same counts, same mutants`, 'pass');
      await S('mark', 'm', 'default)');
      await until(0.68);
      await S('wipe', 'm');
      await S('code', 'm', DIFF_LINES);
      await S('mark', 'm', 'diff -q');
    },
  },
  {
    ch: 'Where the 50 are',
    cap: `${W.noCoverage} no-coverage mutants in ${NOCOV_FILES.length} files`,
    say: 'The fifty mutants in untested code sit in fifteen files. Five files hold most of them.',
    act: async (S) => {
      await S('clear');
      await S('chart', `${W.noCoverage} mutants no test runs`, `${NOCOV_FILES.length} files · --with-uncovered`, 'wide');
      // Together: six count-ups in turn outlast the line
      await Promise.all([
        ...TOP_NOCOV.map(([f, n]) => S('bar', short(f), n, REST_NOCOV, 'warn', '', false, 0)),
        S('bar', `${NOCOV_FILES.length - 5} more files`, REST_NOCOV, REST_NOCOV, 'muted', '', false, 0),
      ]);
    },
  },
  {
    cap: `${EXCEPTIONS.map(([f]) => short(f)).join(' + ')}: ${EXCEPTIONS.reduce((n, [, c]) => n + c, 0)} of the ${W.noCoverage}`,
    say: 'Seventeen of the fifty are in two exception classes. Exchange rate not found has ten, and invalid argument has seven.',
    act: async (S, until) => {
      for (const i of [1, 3, 4, 5]) await S('dimrow', i);
      await until(0.5);
      await S('append', '.chart', `<div class="say"><b>${EXCEPTIONS.reduce((n, [, c]) => n + c, 0)}</b> of the ${W.noCoverage} are in two exception classes</div>`);
    },
  },
  {
    cap: 'PdoProviderBuilder 8 · MoneyLocaleFormatter 7 · PdoProvider 5',
    say: 'Twenty more are in the database rate provider, its builder, and the locale formatter.',
    act: async (S, until) => {
      await S('undim');
      for (const i of [0, 2, 5]) await S('dimrow', i);
      await S('drop', '.chart .say');
      await until(0.5);
      await S('append', '.chart', `<div class="say"><b>${[1, 3, 4].reduce((n, i) => n + TOP_NOCOV[i][1], 0)}</b> more: exchange rates from a database, and locale formatting</div>`);
    },
  },
  {
    ch: 'The 94 survivors',
    cap: `${W.survived} survivors: in code a test runs, and still not caught`,
    say: 'The other group is in covered code. Ninety-four mutants ran against the tests and survived. M S I and covered M S I both count them.',
    act: async (S, until) => {
      await S('clear');
      await S('tiles', `${W.survived} survivors`, 'mutants in code a test runs, that no test caught', tileMarks({}), 'top', TILE_COLS);
      await until(0.35);
      await S('retile', tileMarks({ K: 'k', N: 'n' }));
      await until(0.7);
      await S('key', KEY);
    },
  },
  {
    cap: `UnknownCurrencyException: ${W.survivedByFile[UNKNOWN]} survivors · messages joined from strings`,
    say: 'The largest group has sixteen survivors. They sit in the unknown currency exception, which builds each message by joining strings.',
    act: async (S, until) => {
      await S('clear');
      await S('term', 'u', 'src/Exception/UnknownCurrencyException.php', 'fail', 'big');
      await S('label', 'u', `${W.survivedByFile[UNKNOWN]} survivors`, 'fail');
      await S('code', 'u', hunk(DROP, 2, 0).filter(([s]) => s !== '+').map(([, c]) => `  ${c}`).join('\n'));
      await until(0.5);
      await S('mark', 'u', "'Unknown currency code: '");
    },
  },
  {
    cap: 'Drop or swap a part of the message: every test still passes',
    say: 'Infection drops a part of the message, or swaps the parts, and every test still passes. No test reads the message.',
    act: async (S, until) => {
      await S('wipe', 'u');
      await showHunk(S, 'u', DROP, 2, 0);
      await S('label', 'u', `${DROP.mutator} · Survived`, 'fail');
      await until(0.45);
      await S('wipe', 'u');
      await showHunk(S, 'u', SWAP, 2, 0);
      await S('label', 'u', `${SWAP.mutator} · Survived`, 'fail');
    },
  },
  {
    cap: TOP_MUT.map(([m, n]) => `${m} ${n}`).join(' · '),
    say: 'Across all ninety-four, the two most common changes are a removed part of a joined string, with thirteen, and a removed method call, with twelve.',
    act: async (S, until) => {
      await S('clear');
      await S('chart', `${W.survived} survivors by mutator`, 'the top four · both runs');
      for (const [m, n] of TOP_MUT) await S('bar', m, n, TOP_MUT[0][1], 'fail', '', false, 0);
      await until(0.42);
      for (const i of [1, 2, 3]) await S('dimrow', i);
      await until(0.74);
      await S('undim');
      for (const i of [0, 2, 3]) await S('dimrow', i);
    },
  },
  {
    ch: 'Four tests, 17 more kills',
    cap: `${CAND_TESTS} tests: ${MESSAGE_TESTS} exception messages + CashContext::isEqualTo`,
    say: 'I wrote four tests. Three check exception messages, and one checks when two rounding rules for cash are equal. All four pass on the unchanged library.',
    act: async (S, until) => {
      await S('clear');
      await S('term', 'ct', 'upstream-candidates/CandidateTest.php', 'pass', 'big');
      await S('code', 'ct', CAND_FIRST.join('\n'));
      await S('label', 'ct', `1 of ${CAND_TESTS}`, 'muted');
      await until(0.2);
      await S('mark', 'ct', 'expectExceptionMessage');
      await until(0.45);
      await S('wipe', 'ct');
      await S('code', 'ct', CAND_LAST.join('\n'));
      await S('label', 'ct', `${CAND_TESTS} of ${CAND_TESTS}`, 'muted');
      await until(0.78);
      await S('label', 'ct', `all ${CAND_TESTS} pass`, 'pass');
    },
  },
  {
    cap: `The 2 files, --with-uncovered: ${CAND.before.mutants} mutants · killed ${CAND.before.killed} → ${CAND.after.killed}`,
    say: 'Then I ran Infection with the flag on the two files they target: thirty-four mutants. Killed went from fourteen to thirty-one, so seventeen of the twenty undetected mutants die.',
    act: async (S, until) => {
      await S('clear');
      await S('chart', `${CAND.before.mutants} mutants in 2 files`, CAND.files.map(short).join(' · '), 'xval');
      await S('stack', 'before', [[CAND.before.killed, 'pass'], [CAND.before.survived, 'fail'], [CAND.before.noCoverage, 'warn']], CAND.before.mutants, `killed · ${UNDETECTED(CAND.before)} undetected`, CAND.before.killed);
      await until(0.55);
      await S('stack', 'after', [[CAND.after.killed, 'pass'], [CAND.after.survived, 'fail'], [CAND.after.noCoverage, 'warn']], CAND.after.mutants, `killed · ${UNDETECTED(CAND.after)} undetected`, CAND.after.killed);
      await S('key', [['killed', 'pass'], ['survived', 'fail'], ['no coverage', 'warn']]);
    },
  },
  {
    cap: `${UNDETECTED(CAND.after)} left: 1 equivalent · 1 needs a step 2 test · 1 throw no test runs`,
    say: 'Three are left. One removes a shortcut and still returns the same value, so no test can catch it. One needs a test that rounds to a step of two. The last one is the throw from the start of this video.',
    act: async (S, until) => {
      await until(0.1);
      await S('append', '.chart', `<div class="say"><b>line ${FAST_RETURN.line}, survived:</b> no early return for step 1, but the general path gives the same value</div>`);
      await until(0.48);
      await S('append', '.chart', `<div class="say"><b>line ${FAST_IF.line}, survived:</b> step === 1 becomes step === 2, so CashContext(2) skips its rounding</div>`);
      await until(0.72);
      await S('append', '.chart', `<div class="say"><b>line ${THROW.line}, no coverage:</b> the deleted throw in the CashContext constructor</div>`);
    },
  },
  {
    ch: 'What to do',
    cap: `Report the MSI from the --with-uncovered run, next to Covered Code MSI`,
    say: 'So which M S I? The lower one, because it also counts the code your tests never run. Put covered M S I next to it: that says how well the tests check the code they run.',
    act: async (S, until) => {
      await S('clear');
      await S('card', `<h1>What to do</h1><ul>${change(1, 'report the lower MSI, with Covered Code MSI next to it', '')}</ul>`);
      await until(0.2);
      await S('append', '.card li span', 'MSI: also counts the code the tests never run');
      await until(0.55);
      await S('append', '.card li span', ' · covered: how well they check the code they run');
      await S('on', '.card li:last-child');
    },
  },
  {
    cap: 'Run --with-uncovered: on defaults, MSI = Covered Code MSI',
    say: 'To get it, run Infection with uncovered. Without that flag, M S I and covered M S I are the same number. Here, M S I came out five point two points lower.',
    act: async (S, until) => {
      await S('append', '.card ul', change(2, 'run --with-uncovered', ''));
      await until(0.35);
      await S('append', '.card li:last-child span', 'without it, MSI = Covered Code MSI');
      await until(0.7);
      await S('append', '.card li:last-child span', ` · here ${fx(D.msi)}% → ${fx(W.msi)}%`);
      await S('on', '.card li:last-child');
    },
  },
  {
    cap: `Mutation Code Coverage ${D.mutationCodeCoverage}% on defaults is not full coverage`,
    say: 'Do not read one hundred percent mutation code coverage on defaults as full coverage. With the flag it was ninety-four.',
    act: async (S, until) => {
      await S('append', '.card ul', change(3, `${D.mutationCodeCoverage}% Mutation Code Coverage on defaults is not full coverage`, ''));
      await until(0.45);
      await S('append', '.card li:last-child span', `with the flag: ${fx(W.mutationCodeCoverage)}%`);
    },
  },
  {
    cap: 'Assert the message of an expected exception, not only its class',
    say: 'And for the survivors, assert the message of an expected exception, not only its class.',
    act: async (S, until) => {
      await S('append', '.card ul', change(4, 'assert the message of an expected exception', ''));
      await until(0.45);
      await S('append', '.card li:last-child span', 'not only its class');
    },
  },
];

const END_SECONDS = 10;
const END_SAY = 'The setup, both runs and the four tests are linked in the description.';

test('record the walkthrough', async ({ browser }, testInfo) => {
  const says = [...steps.map((s) => s.say), END_SAY];
  let clips = says.map(speech);
  if (NARRATE_CHECK && !FAST) {
    const tsv = path.join(outDir, 'narration-pre.tsv');
    fs.writeFileSync(tsv, says.map((s) => `0\t${s}`).join('\n') + '\n');
    execFileSync(NARRATE_CHECK, [tsv, path.join(outDir, 'audio'), VOICE, SPEED, '4'], { stdio: 'inherit' });
    clips = says.map(speech);
  }
  if (PLAN) {
    // The same timing as an HQ recording whose actions fit inside the narration
    let t = 0.4;
    const tsv: string[] = [];
    const chapters: string[] = [];
    for (const [i, step] of steps.entries()) {
      if (step.ch) chapters.push(`${chapters.length ? `${Math.floor(t / 60)}:${String(Math.floor(t) % 60).padStart(2, '0')}` : '0:00'} ${step.ch}`);
      tsv.push(`${t.toFixed(2)}\t${step.say}`);
      t += clips[i].seconds + (steps[i + 1]?.ch || i === steps.length - 1 ? GAP_OUT : GAP_IN) / 1000;
    }
    tsv.push(`${t.toFixed(2)}\t${END_SAY}`);
    fs.writeFileSync(path.join(outDir, 'narration.tsv'), tsv.join('\n') + '\n');
    fs.writeFileSync(path.join(outDir, 'chapters.txt'), chapters.join('\n') + '\n');
    console.log(`predicted ${(t + END_SECONDS).toFixed(1)} s\n${chapters.join('\n')}`);
    return;
  }
  const viewport = testInfo.project.use.viewport!;
  const context = await browser.newContext(HQ
    ? { viewport, deviceScaleFactor: 2 }
    : { viewport, recordVideo: { dir: testInfo.outputDir, size: viewport } });
  const page: Page = await context.newPage();
  const frames: { t: number; file: string }[] = [];
  const frameDir = path.join(outDir, 'hq-frames');
  let cdp: Awaited<ReturnType<typeof context.newCDPSession>> | undefined;
  if (HQ && !FAST) {
    fs.rmSync(frameDir, { recursive: true, force: true });
    fs.mkdirSync(frameDir, { recursive: true });
    cdp = await context.newCDPSession(page);
    cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
      const file = path.join(frameDir, `${String(frames.length).padStart(6, '0')}.jpg`);
      fs.writeFileSync(file, Buffer.from(data, 'base64'));
      frames.push({ t: metadata.timestamp! * 1000, file });
      cdp!.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
    });
  }
  await page.goto('file://' + path.join(here, 'stage.html'));
  await page.evaluate(() => document.fonts.ready);
  const S: Stage = (fn, ...args) => page.evaluate(([f, a]) => (window as any).S[f as string](...(a as unknown[])), [fn, args] as const);

  if (cdp) await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 92, maxWidth: viewport.width, maxHeight: viewport.height, everyNthFrame: 1 });
  const start = Date.now();
  const at = () => (Date.now() - start) / 1000;
  const cues: { at: number; wav: string; say: string }[] = [];
  const gapAfter = (i: number) => (HQ ? (steps[i + 1]?.ch || i === steps.length - 1 ? GAP_OUT : GAP_IN) : GAP);
  const cue = (i: number, say: string) => {
    const now = at();
    const late = i && !FAST ? now - cues[i - 1].at - clips[i - 1].seconds - gapAfter(i - 1) / 1000 : 0;
    if (late > MAX_LATE) throw new Error(`line ${i + 1} starts ${late.toFixed(1)} s late ("${say.slice(0, 50)}"): shorten the actions of the step before it, or record again if the take stalled`);
    cues.push({ at: now, wav: clips[i].wav, say });
  };
  const chapters: string[] = [];
  let chapter = 0;
  // A system sleep freezes the take but not the clock, which leaves a silent gap in the video: fail the take instead
  let tick = Date.now();
  let stalled = 0;
  const watch = setInterval(() => { stalled = Math.max(stalled, Date.now() - tick); tick = Date.now(); }, 250).unref();
  const noStall = (where: string) => {
    if (stalled > 10000) throw new Error(`the take stalled ${(stalled / 1000).toFixed(1)} s at ${where} (system sleep?): record again`);
  };
  if (FAST) {
    fs.rmSync(path.join(outDir, 'frames'), { recursive: true, force: true });
    fs.mkdirSync(path.join(outDir, 'frames'), { recursive: true });
  }
  await page.waitForTimeout(400);
  const wrapped: string[] = [];
  const clipped: string[] = [];
  for (const [i, step] of steps.entries()) {
    if (step.ch) {
      await S('chapter', ++chapter, step.ch);
      const t = Math.floor(at());
      chapters.push(`${chapter === 1 ? '0:00' : `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`} ${step.ch}`);
    }
    const began = Date.now();
    cue(i, step.say);
    await S('caption', step.cap);
    if (await page.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.getElementById('cap')!); return r.getClientRects().length > 1; })) wrapped.push(`step ${i + 1}: ${step.cap}`);
    await S('fresh');
    const until = async (f: number) => { if (!FAST) await page.waitForTimeout(Math.max(0, f * clips[i].seconds * 1000 - (Date.now() - began))); };
    await step.act?.(S, until);
    // The screencast can skip the last paint before the page goes idle, which holds a stale frame
    if (cdp) {
      const t = Date.now();
      const file = path.join(frameDir, `settled-${String(i).padStart(3, '0')}.jpg`);
      await page.screenshot({ path: file, type: 'jpeg', quality: 92, scale: 'css' });
      frames.push({ t, file });
    }
    // A line that the edge of its pane cuts through reads as a broken frame
    const cutLines = await page.evaluate(() => [...document.querySelectorAll('.pane .body')].flatMap((body) => {
      const box = body.getBoundingClientRect();
      return [...body.children].filter((l) => {
        const r = l.getBoundingClientRect();
        return l.textContent && r.bottom > box.top + 1 && r.top < box.bottom - 1 && (r.top < box.top - 1 || r.bottom > box.bottom + 1);
      }).map((l) => l.textContent!.trim());
    }));
    if (cutLines.length) clipped.push(`step ${i + 1} (${step.cap}): ${cutLines.join(' | ')}`);
    if (!FAST) await page.waitForTimeout(Math.max(HOLD, clips[i].seconds * 1000 + gapAfter(i) - (Date.now() - began)));
    noStall(`step ${i + 1}`);
    if (FAST) {
      await page.waitForTimeout(1000);
      await page.screenshot({ path: path.join(outDir, 'frames', `${String(i + 1).padStart(2, '0')}.png`) });
    }
  }
  if (wrapped.length) throw new Error(`captions wider than one line:\n${wrapped.join('\n')}`);
  if (clipped.length) throw new Error(`lines cut by the edge of their pane:\n${clipped.join('\n')}`);
  const endRows = [
    ['write-up', 'garyparker.dev/blog/\ninfection-msi-vs-covered-msi-php'],
    ['source', 'github.com/qa-gary-parker/\npoc-mutation-testing-brick-money'],
  ];
  const endSum = `Infection ${ENV.infection} · brick/money: MSI ${fx(D.msi)}% by default, ${fx(W.msi)}% with --with-uncovered`;
  await S('end', endRows.slice(0, 1), '');
  cue(steps.length, END_SAY);
  if (FAST) {
    await S('end', endRows, endSum);
    await page.screenshot({ path: path.join(outDir, 'frames', 'end.png') });
    await context.close();
    return;
  }
  // The end card fills in over its time on screen, so no frame holds for 5 s
  await page.waitForTimeout(END_SECONDS * 1000 / 3);
  await S('end', endRows, '');
  await page.waitForTimeout(END_SECONDS * 1000 / 3);
  await S('end', endRows, endSum);
  await page.waitForTimeout(END_SECONDS * 1000 / 3);
  noStall('the end card');
  clearInterval(watch);
  const length = at();

  const webm = path.join(outDir, 'walkthrough.webm');
  let videoIn: string[];
  if (HQ) {
    await cdp!.send('Page.stopScreencast');
    await context.close();
    // Frames arrive only when the page changes: hold each until the next one.
    frames.sort((a, b) => a.t - b.t);
    const list = frames.map((f, i) => {
      const end = i + 1 < frames.length ? frames[i + 1].t : start + length * 1000;
      return `file '${f.file}'\nduration ${(Math.max(1, end - Math.max(f.t, start)) / 1000).toFixed(4)}`;
    });
    const concat = path.join(frameDir, 'list.txt');
    fs.writeFileSync(concat, list.join('\n') + `\nfile '${frames[frames.length - 1].file}'\n`);
    const firstAt = Math.max(0, (frames[0].t - start) / 1000);
    videoIn = ['-f', 'concat', '-safe', '0', '-i', concat];
    if (firstAt > 0.01) videoIn = ['-itsoffset', firstAt.toFixed(3), ...videoIn];
  } else {
    const video = page.video()!;
    await context.close();
    await video.saveAs(webm);
    videoIn = ['-i', webm];
  }
  fs.writeFileSync(path.join(outDir, 'chapters.txt'), chapters.join('\n') + '\n');
  fs.writeFileSync(path.join(outDir, 'narration.tsv'), cues.map((c) => `${c.at.toFixed(2)}\t${c.say}`).join('\n') + '\n');

  const inputs = cues.flatMap((c) => ['-i', c.wav]);
  const delays = cues.map((c, i) => `[${i + 1}:a]adelay=${Math.round(c.at * 1000)}:all=1[a${i}]`).join(';');
  const mix = cues.map((_, i) => `[a${i}]`).join('');
  // HQ voice chain: rumble cut, less boxiness, presence, de-ess, gentle compression, faint room tone, -14 LUFS (YouTube)
  const voice = HQ
    ? 'highpass=f=80,equalizer=f=300:t=q:w=1:g=-2,equalizer=f=3500:t=q:w=1.2:g=2.5,deesser=i=0.4,acompressor=threshold=-20dB:ratio=3:attack=5:release=120:makeup=2'
    : 'anull';
  const room = HQ ? `;anoisesrc=colour=brown:amplitude=0.0035:sample_rate=48000:duration=${length.toFixed(3)},lowpass=f=3000[room]` : '';
  const voiceMix = `${mix}amix=inputs=${cues.length}:normalize=0:duration=longest,apad,${voice}`;
  const audio = HQ
    ? `${delays}${room};${voiceMix}[v];[v][room]amix=inputs=2:normalize=0:duration=first,loudnorm=I=-14:TP=-1:LRA=11[aout]`
    : `${delays};${voiceMix},loudnorm=I=-16:TP=-1.5:LRA=11[aout]`;
  const video = HQ ? ['-vf', 'fps=30', '-c:v', 'libx264', '-crf', '14', '-preset', 'slow', '-tune', 'stillimage'] : ['-c:v', 'libx264', '-crf', '20', '-preset', 'medium'];
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...videoIn, ...inputs,
    '-filter_complex', audio,
    '-map', '0:v', '-map', '[aout]', ...video, '-pix_fmt', 'yuv420p', '-r', '30',
    '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-t', length.toFixed(3), '-movflags', '+faststart', path.join(outDir, 'walkthrough.mp4')]);
  if (HQ) {
    const LIMIT = 'alimiter=limit=0.5:attack=3:release=60:level=false';
    // Loudness passes: measure the mix, then apply linear gain to -14 LUFS / -1 dBTP.
    // One pass can leave the AAC true peak above -0.9 dBFS; a second pass brings it under.
    const mp4 = path.join(outDir, 'walkthrough.mp4');
    const tmp = path.join(outDir, 'walkthrough.pre-loudnorm.mp4');
    for (let pass = 0; pass < 2; pass++) {
      fs.renameSync(mp4, tmp);
      const err = spawnSync('ffmpeg', ['-hide_banner', '-i', tmp, '-af', `${LIMIT},loudnorm=I=-14:TP=-1:LRA=11:print_format=json`, '-f', 'null', '-'], { encoding: 'utf8' }).stderr;
      const m = JSON.parse(err.slice(err.lastIndexOf('{'), err.lastIndexOf('}') + 1));
      execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', tmp, '-c:v', 'copy', '-af',
        `${LIMIT},loudnorm=I=-14:TP=-1:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true,aresample=48000`,
        '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', mp4]);
      fs.rmSync(tmp);
    }
  }
  console.log(`walkthrough.mp4 ${length.toFixed(1)} s, ${cues.length} lines, ${clips.reduce((a, l) => a + l.seconds, 0).toFixed(1)} s of speech`);
  console.log(chapters.join('\n'));
});
