# Test coverage

What the tests cover, measured on 18 December 2026 in CI with Node.js 26. The current percentage of lines on `main` is in [coverage.json](https://raw.githubusercontent.com/AraneaDev/argos/gh-pages/coverage.json), which CI writes after every merge.

| | Covered | Required |
| --- | --- | --- |
| Lines | 92% | 80% |
| Statements | 89% | 80% |
| Functions | 89% | 80% |
| Branches | 84% | 70% |

The measurement includes 1,794 Jest tests in 63 files. The pane and the capture tools have their own Vitest tests, which are not in these numbers.

## Per part

| Part of `src` | Lines | Branches |
| --- | --- | --- |
| `database` | 99% | 86% |
| `schema` | 98% | 88% |
| `utils` | 98% | 92% |
| `activity` | 98% | 93% |
| `classes` | 97% | 92% |
| `database/adapters` | 96% | 93% |
| `policy` | 96% | 90% |
| `migration` | 95% | 85% |
| `tools` | 94% | 86% |
| `management` | 92% | 81% |
| `terminal` | 91% | 79% |
| `ui` | 89% | 79% |
| `credentials` | 89% | 81% |
| `service` | 87% | 78% |
| `storage` | 84% | 75% |
| `cli` | 77% | 71% |

## What the numbers leave out

- **Separate processes.** Several tests start `argos` or the service as a real process. What runs there is tested and not counted, which explains part of the lower numbers for `cli` and `service`.
- **Windows.** The code for named pipes and access lists only runs on Windows. CI runs on Linux.
- **Keychains.** CI has no desktop session, so the tests use a replacement for the operating system's credential store.
- **Real servers.** The adapters for PostgreSQL, MySQL and SQL Server are tested with a fake driver. There is one test for a [real MySQL server](testing-guide.md#real-servers), and it is off by default.
- **Entry points.** `src/cli.ts`, `src/index.ts`, `src/setup.ts` and `src/setup` are excluded from the measurement.

A covered line has run during a test. That does not prove the test would notice if the line were wrong.

## Measure it yourself

```bash
npm run test:coverage
```

Open `coverage/index.html` to see which lines are missed. CI keeps the same report for every run, as the artifact `coverage-report`.

## Keeping it up

CI fails if a total falls below the required value in `jest.config.json`. For a change in `src/policy`, `src/classes` or `src/storage`, look at the branches and not only the lines: a refusal that is never tested is exactly the kind of thing that breaks unnoticed.
