# poc-mutation-testing-brick-money

Infection on a real open-source PHP library: [brick/money](https://github.com/brick/money) at a pinned commit, with its own test suite unchanged. This is the demo repo for chapter 9 of [Mutation Testing for the AI Era](https://garyparker.dev/mutation-testing).

## Result

**The question:** Infection reports an MSI and a covered code MSI. When do they differ?

**The answer:** by default, never. Infection 0.35.13 mutates only code that a test covers, so "Mutation Code Coverage" reads 100% and MSI equals covered MSI. Add `--with-uncovered` and it also mutates code no test runs. brick/money's suite then scores 82.98% MSI against 88.19% covered MSI.

A survivor is a change to the code that no test noticed. It is not a bug in brick/money. It can point to a missing test, unless it is an equivalent mutant, which no test can catch (one is listed below).

| Run | Mutants | Killed | Survived | No coverage | MSI | Covered MSI | Mutation code coverage |
|---|---|---|---|---|---|---|---|
| `default` | 796 | 702 | 94 | 0 | 88.19% | 88.19% | 100% |
| `--with-uncovered` | 846 | 702 | 94 | 50 | 82.98% | 88.19% | 94.09% |

Covered MSI is 88.19% in both runs; only MSI changes. The 50 no-coverage mutants sit in 15 files:

- `ExchangeRateNotFoundException` 10, `PdoProviderBuilder` 8, `InvalidArgumentException` 7, `MoneyLocaleFormatter` 7, `PdoProvider` 5.
- 10 more files hold 13 between them.

Each run ran twice. Both runs gave the same counts and the same mutants (compared by file, line, mutator and diff). The measure script fails if they differ.

How the gap was made: no test file or assertion was edited. The suite is brick/money's own. The only change is one Infection flag. Other options considered: a scoped run (only `tests/MoneyTest.php`) or a class added to the subject. The flag is the smaller change, and it is what a reader would run on their own repo.

Run times are not a claim from this repo. Local runs on a busy laptop gave 27-67 s. Quote times only from the CI runs of [`measure.yml`](.github/workflows/measure.yml).

Limits: one library, one commit, Infection's `@default` mutators.

## Survivors that tests would kill

Four tests are in [`upstream-candidates/CandidateTest.php`](upstream-candidates/CandidateTest.php). They pass on the pinned commit. `scripts/candidates.sh` adds them to the subject and reruns Infection with `--with-uncovered` on the two files they target (`UnknownCurrencyException.php`, `CashContext.php`). Of 20 undetected mutants, 17 die: 14 killed before, 31 after, out of 34. Output: [`results/upstream-candidates/summary.json`](results/upstream-candidates/summary.json). No upstream PR is open.

- `IsoCurrencyProvider::getCurrency('XYZ')`: assert the message `Unknown currency code: XYZ.` (kills the 5 survivors on line 34).
- `getCurrencyByNumericCode(999999)`: assert `Unknown numeric currency code: 999999.` (5, line 44).
- `getCurrencyForCountry('XX')`: assert `No currency found for country XX.` (5, line 54).
- Each of these three also reaches the `parent::__construct($message)` call that all the messages share (1, line 24).
- `CashContext::isEqualTo`: same step is true, different step is false, other context type is false (1, line 78).
- Still undetected, 3 mutants in `CashContext`:
  - Line 48, an equivalent mutant: it removes the early return for step 1. The general path returns the same value.
  - Line 47, not equivalent: `step === 1` becomes `step === 2`, so `CashContext(2)` skips the step rounding. USD 1.01 with `HalfUp` gives 1.01 and not 1.02. No candidate test covers this.
  - Line 38, no coverage: it removes the `throw` for a step below 1.
- The same message pattern covers most of the 17 no-coverage mutants in `ExchangeRateNotFoundException` and `InvalidArgumentException`.

## Run it again

```bash
scripts/setup.sh                    # clones brick/money at the pinned commit, installs it and Infection
scripts/measure.sh default          # rewrites results/default/
scripts/measure.sh with-uncovered   # rewrites results/with-uncovered/
```

Needs PHP 8.3 with `dom`, `intl` (ICU 77.1: ICU 78 changes the `de_CH` thousands separator and fails 3 tests), `pdo_sqlite`, `mbstring`, a coverage driver (PCOV), `zend.assertions=1`, Composer 2 and `jq`. With assertions compiled out (`-1`, the production default) one `assert()` mutant in `PdoProvider.php` is not covered, so the counts change by one.

## Files

- [`scripts/setup.sh`](scripts/setup.sh): fetches brick/money at [`93f145c`](https://github.com/brick/money/tree/93f145c6c9f5b58160e2967088e7e083722e28cc) into `subject/` (git-ignored), then installs its locked dependencies and `tools/`.
- [`tools/composer.json`](tools/composer.json) and `composer.lock`: pin Infection 0.35.13.
- [`config/infection.json5`](config/infection.json5): mutates `src`, default mutators, JSON log.
- [`scripts/candidates.sh`](scripts/candidates.sh): runs the candidate tests and writes `results/upstream-candidates/`.
- [`scripts/measure.sh`](scripts/measure.sh): runs the suite once, runs Infection twice, fails if the runs differ, writes `results/<scenario>/`.
- `results/<scenario>/`: `summary.json` (the numbers above), `mutants.json` (every survivor and no-coverage mutant with its diff), `test.txt`, `infection-1.txt`, `infection-2.txt`, `env.json` (versions, machine, local run times).
- [`.github/workflows/measure.yml`](.github/workflows/measure.yml): runs both scenarios and fails if `summary.json` or `mutants.json` changes.

## Method

- Tools: Infection 0.35.13, PHPUnit 11.5.58 (brick/money's own lock file), PHP 8.3.21 with `zend.assertions=1`, PCOV, macOS arm64, as recorded in `results/*/env.json`.
- The series spec pins PHPUnit 13.4.8. That release needs PHP 8.5.12 or later, and brick/money requires `^11.0`, so the subject's locked 11.5.58 is used.
- Infection uses `--threads=max`. MSI = (killed + timeouts) / all mutants. Covered MSI leaves out no-coverage mutants.

brick/money is MIT licensed. This is a proof of concept and not a maintained library.

<!-- links:start -->
## Links

- Write-up: [Infection MSI vs Covered MSI: 88.19% or 82.98% on the Same PHP Suite](https://garyparker.dev/blog/infection-msi-vs-covered-msi-php)
- Video: [youtu.be/PCOoumguyJE](https://youtu.be/PCOoumguyJE)
- More experiments: [garyparker.dev/measured](https://garyparker.dev/measured)
- Newsletter: [garyparker.dev/newsletter](https://garyparker.dev/newsletter)
<!-- links:end -->
