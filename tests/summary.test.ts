import { describe, it, expect } from 'vitest';
import { fixProse } from '../src/lib/prose.js';
import { computeVerdict, buildSummaryComment, buildRunDetails, SUMMARY_MARKER } from '../src/lib/summary.js';
import type { CoverageRow, RunSummary, VerifiedFinding } from '../src/lib/types.js';

const counts = (blocker = 0, major = 0, minor = 0, nit = 0) => ({ blocker, major, minor, nit });

const run = (over: Partial<RunSummary>): RunSummary => ({
  verdict: 'x', prScore: 100, prBand: '🟢 Ready', counts: counts(), coverage: [], gaps: [], notReviewed: [],
  requirementsVerified: true, usedBasicModel: false, contextTruncated: false,
  modelsUsed: [], budgetUsd: 3, spentUsd: 0.1, ...over,
});

const finding: VerifiedFinding = {
  findingId: 'f1', agent: 'security', mergedAgents: ['security'], file: 'a.js', line: 3,
  title: 'XSS', verifiedEvidence: 'x', why: 'w', suggestion: 's', status: 'keep',
  impact: 9, certainty: 8, blastRadius: 8, score: 25, tier: 'blocker',
};

const row = (agent: string, over: Partial<CoverageRow> = {}): CoverageRow => ({
  agent, status: 'done', model: 'gpt-5', capability: 'high', findings: 0, dropped: 0, ...over,
});

/** Everything the run collapsed behind <details>; '' when there is no block. */
const details = (body: string): string => body.match(/<details>[\s\S]*?<\/details>/)?.[0] ?? '';
/** The comment a reader sees without clicking anything: the body minus the details block. */
const openBody = (body: string): string => body.replace(/<details>[\s\S]*?<\/details>/g, '');
/** The last non-empty line: where the footer belongs. */
const lastLine = (body: string): string => body.trimEnd().split('\n').pop() ?? '';

// A full run: every disclosure has content, so a dropped section shows up as a
// missing name rather than an empty case nobody notices.
const fullRun = (): RunSummary =>
  run({
    counts: counts(1, 2),
    coverage: [
      row('security', { findings: 1, dropped: 1 }),
      row('requirements', { findings: 1 }),
      row('e2e-tests', { status: 'partial' }),
      row('architecture'),
      row('regression', { dropped: 2 }),
      row('performance', { status: 'failed', model: 'gpt-5-mini', capability: 'standard' }),
      row('standards'),
    ],
    gaps: [
      { file: 'src/b.ts', clean: true },
      { file: 'src/c.ts', clean: false, note: 'unhandled rejection in the retry loop' },
    ],
    notReviewed: [
      { file: 'fixtures/big.json', reason: 'over per-file cap (412 changed lines)' },
      { file: 'assets/sprite.png', reason: 'skip pattern' },
    ],
  });

// PLAN's representative run: 3 findings, full coverage, gaps, not-reviewed rows.
const representative = (): { findings: VerifiedFinding[]; run: RunSummary } => ({
  findings: [
    finding,
    { ...finding, findingId: 'f2', tier: 'major', file: 'src/api/users.ts', line: 88, title: 'Missing rate limit on password reset' },
    { ...finding, findingId: 'f3', tier: 'major', file: 'src/api/users.ts', line: 120, title: 'Password stored in plain text' },
  ],
  run: { ...fullRun(), verdict: '❌ Needs work — 1 blocker, 2 majors', spentUsd: 0.412, requirementsVerified: false },
});

// The pinned comment is the thing a human reads on the PR. The disclosures stay
// (AGENTS.md: declared coverage beats fake coverage) but they ship collapsed, so
// the open body is the verdict and the findings.
describe('disclosures ship collapsed under Run details', () => {
  it('does not open with a Coverage, gap-check or not-reviewed section', () => {
    const s = buildSummaryComment('a/b', 1, [finding], fullRun());
    expect(s).not.toMatch(/^### Coverage$/m);
    expect(s).not.toMatch(/^### Files no specialist flagged/m);
    expect(s).not.toMatch(/^### Not deeply reviewed/m);
    expect(openBody(s)).not.toContain('| specialist | status |');
  });

  it('renders one details block whose heading counts the run', () => {
    const s = buildSummaryComment('a/b', 1, [finding], fullRun());
    expect(s.match(/<details>/g)).toHaveLength(1);
    expect(details(s)).toContain('<summary>Run details — 7 specialists · 2 files gap-checked · 2 files not deeply reviewed</summary>');
  });

  it('loses nothing: every coverage row, gap file and not-reviewed file is in the block', () => {
    const r = fullRun();
    const d = details(buildSummaryComment('a/b', 1, [finding], r));
    for (const c of r.coverage)
      expect(d).toContain(`| ${c.agent} | ${c.status} | \`${c.model}\` | ${c.capability} | ${c.findings} | ${c.dropped} |`);
    expect(d).toContain('`src/b.ts`');
    expect(d).toContain('`src/c.ts`');
    expect(d).toContain('unhandled rejection in the retry loop');
    expect(d).toContain('`fixtures/big.json` — over per-file cap (412 changed lines)');
    expect(d).toContain('`assets/sprite.png`');
    expect(d).toContain('skip pattern');
  });

  it('keeps the table footnotes next to the table, inside the block', () => {
    const d = details(buildSummaryComment('a/b', 1, [finding], fullRun()));
    expect(d).toMatch(/¹ declared model capability · ² candidates the second pass could not verify/);
  });

  it('states that no specialist completed instead of showing an empty table', () => {
    const d = buildRunDetails(run({}));
    expect(d).toMatch(/^<details>/);
    expect(d).toMatch(/No specialist completed this run\./);
    expect(d).not.toContain('| specialist | status |');
  });
});

// The findings list is the reason the comment exists: it stays open, and one
// line says how many there are and where to read them.
describe('findings list', () => {
  it('opens with a Findings header and a lead line pointing at the inline comments', () => {
    const s = buildSummaryComment('a/b', 1, [finding, { ...finding, findingId: 'f2', tier: 'nit' }], run({}));
    expect(s).toMatch(/^### Findings$/m);
    expect(s).toMatch(/^2 findings — each one is an inline comment on the diff\.$/m);
    expect(s).toMatch(/\*\*💀 Blocker — 1\*\*/);
    expect(s).toMatch(/\*\*🔵 Nit — 1\*\*/);
  });

  it('says finding, not findings, for one', () => {
    expect(buildSummaryComment('a/b', 1, [finding], run({}))).toMatch(/^1 finding — it is an inline comment on the diff\.$/m);
  });

  it('renders no header and no lead line when nothing survived', () => {
    const s = buildSummaryComment('a/b', 1, [], fullRun());
    expect(s).not.toMatch(/### Findings/);
    expect(s).not.toMatch(/inline comment/);
    expect(s).toMatch(/^\*\*Verdict:\*\*/m);
    expect(details(s)).toContain('<summary>Run details');
  });
});

// These change how much to trust the review, so the reader sees them without
// clicking anything.
describe('risk caveats stay in the open', () => {
  it('states unverified requirements as one warning line, outside the details block', () => {
    const open = openBody(buildSummaryComment('a/b', 1, [finding], run({ requirementsVerified: false })));
    expect(open).toMatch(
      /^⚠️ Requirements unverified — no linked issue found\. The requirements check ran against the PR description only; link it with `Closes #N` for a real requirements pass\.$/m,
    );
    // the whole caveat is that one line: no heading, no paragraph under it
    expect(open).not.toMatch(/No linked GitHub issue was found/);
    expect(open).not.toMatch(/### Requirements/);
  });

  it('states truncated context as one warning line, outside the details block', () => {
    const open = openBody(buildSummaryComment('a/b', 1, [finding], run({ contextTruncated: true })));
    expect(open).toMatch(/^⚠️ Context was truncated to fit the model window — file coverage is partial\.$/m);
  });

  it('states basic-capability models as one warning line, outside the details block', () => {
    const open = openBody(
      buildSummaryComment('a/b', 1, [finding], run({
        usedBasicModel: true,
        modelsUsed: [
          { role: 'security', model: 'llama3.1:8b', capability: 'basic' },
          { role: 'verifier', model: 'llama3.1:8b', capability: 'basic' },
        ],
      })),
    );
    expect(open).toMatch(/^⚠️ Models used: `llama3\.1:8b` \(basic\) — expect shallower security and regression analysis/m);
    expect(open.match(/`llama3\.1:8b`/g)).toHaveLength(1);
  });

  it('sits between the findings and the collapsed run details', () => {
    const s = buildSummaryComment('a/b', 1, [finding], run({ requirementsVerified: false, contextTruncated: true }));
    const caveat = s.indexOf('⚠️ Requirements unverified');
    expect(s.indexOf('### Findings')).toBeLessThan(caveat);
    expect(caveat).toBeLessThan(s.indexOf('<details>'));
  });
});

// One line, at the bottom, after the disclosures: what the reader should take
// the comment for.
describe('advisory footer', () => {
  it('closes the comment with the advisory line instead of opening with it', () => {
    const s = buildSummaryComment('a/b', 1, [finding], fullRun(), false);
    expect(lastLine(s)).toBe('_Heimdall is advisory: it never approves and never gates. Humans merge._');
    expect(s).not.toMatch(/Advisory review by Heimdall \(multi-agent\)/);
    // verdict line right under the title: the reader sees the verdict first
    expect(s.split('\n').slice(0, 4)).toEqual([
      SUMMARY_MARKER,
      expect.stringContaining('Heimdall review'),
      '',
      expect.stringMatching(/^\*\*Verdict:\*\*/),
    ]);
  });

  it('still says the run requests changes when a blocker gates it', () => {
    const s = buildSummaryComment('a/b', 1, [finding], run({ counts: counts(1, 2) }), true);
    expect(lastLine(s)).toBe(
      '_Heimdall is advisory: it never approves. This run **requests changes** — blockers must be resolved before merge. Humans merge._',
    );
  });
});

// Spend and teach-mode counts belong with the rest of the run's housekeeping:
// declared, inside the block, one line each.
describe('budget and teach lines', () => {
  it('reports spend inside the block and opens no Notes section', () => {
    const s = buildSummaryComment('a/b', 1, [finding], run({ budgetUsd: 3, spentUsd: 0.412 }));
    expect(details(s)).toContain('LLM budget: $0.412 of $3.00.');
    expect(openBody(s)).not.toMatch(/### Notes/);
    expect(openBody(s)).not.toMatch(/LLM budget/);
  });

  it('says nothing about spend when the run had no budget', () => {
    expect(buildSummaryComment('a/b', 1, [finding], run({ budgetUsd: 0, spentUsd: 0 }))).not.toMatch(/LLM budget/);
  });

  it('reports what teach mode did inside the block', () => {
    const d = details(buildSummaryComment('a/b', 1, [finding], run({ teach: { below: 60, eligible: 3, taught: 2, fallback: 1 } })));
    expect(d).toMatch(/^Teach mode: 2 findings under 60\/100 explained in full, 1 kept the terse comment\.$/m);
  });
});

// The deliverable: what a reader sees without clicking shrinks, and the parts
// that shrink are the disclosures, never the disclosures themselves.
describe('the open comment stays short', () => {
  it('keeps the un-clicked body under 900 characters and every disclosure in the body', () => {
    const { findings, run: r } = representative();
    const s = buildSummaryComment('acme/shop', 42, findings, r, true);
    expect(openBody(s).length).toBeLessThan(900);
    for (const c of r.coverage) expect(s).toContain(c.agent);
    for (const g of r.gaps) expect(s).toContain(g.file);
    for (const n of r.notReviewed) expect(s).toContain(n.file);
    expect(s).toContain('dropped');
    expect(s).toContain('2 majors');
  });
});

// The score map is private: GitHub sees tier labels, nothing else.
describe('the private numbers stay private', () => {
  it('leaks no sub-score and no total', () => {
    const { findings, run: r } = representative();
    const s = buildSummaryComment('acme/shop', 42, findings, { ...r, teach: { below: 60, eligible: 3, taught: 2, fallback: 1 } }, true);
    for (const banned of ['impact=', 'certainty=', 'blastRadius', 'blast=', 'score: 25', 'score 25'])
      expect(s).not.toContain(banned);
    expect(s).not.toMatch(/\bimpact\b/i);
    expect(s).not.toMatch(/\bcertainty\b/i);
    expect(s).toMatch(/Blocker/);
  });
});

// The publisher runs the summary through the prose gate before posting; a body
// that needed fixing would mean the comment ships with declared corrections.
describe('the built body passes the prose gate untouched', () => {
  it('needs no prose fixes for a full run and for a clean run', () => {
    const { findings, run: r } = representative();
    const full = fixProse(
      buildSummaryComment('acme/shop', 42, findings, { ...r, usedBasicModel: true, contextTruncated: true }, true),
    );
    expect(full.fixes).toEqual([]);
    const clean = fixProse(buildSummaryComment('acme/shop', 42, [], run({ verdict: computeVerdict(counts()) })));
    expect(clean.fixes).toEqual([]);
  });
});

describe('computeVerdict', () => {
  it('prioritizes blockers, then majors, then minors', () => {
    expect(computeVerdict(counts(1))).toMatch(/Needs work/);
    expect(computeVerdict(counts(0, 2))).toMatch(/2 majors/);
    expect(computeVerdict(counts(0, 0, 1))).toMatch(/Comment only/);
    expect(computeVerdict(counts())).toMatch(/No findings/);
  });

  it('counts majors in a blocker verdict the same way', () => {
    expect(computeVerdict(counts(1, 2))).toBe('❌ Needs work — 1 blocker, 2 majors');
    expect(computeVerdict(counts(2, 1))).toBe('❌ Needs work — 2 blockers, 1 major');
  });
});

describe('buildSummaryComment', () => {
  it('always carries the marker as its first line and the advisory tone', () => {
    const s = buildSummaryComment('acme/x', 1, [], run({}));
    expect(s.split('\n')[0]).toBe(SUMMARY_MARKER); // re-runs find it and update in place
    expect(s).toMatch(/never approves and never gates/);
  });

  it('declares the gate when a blocker requests changes', () => {
    const s = buildSummaryComment('acme/x', 1, [finding], run({ counts: counts(1) }));
    expect(s).toMatch(/requests changes/);
    expect(s).not.toMatch(/never gates/);
  });

  it('declares unverified requirements only when the ticket is missing', () => {
    expect(openBody(buildSummaryComment('a/b', 1, [], run({ requirementsVerified: false })))).toMatch(/Requirements unverified/);
    expect(buildSummaryComment('a/b', 1, [], run({ requirementsVerified: true }))).not.toMatch(/Requirements unverified/);
  });

  it('discloses basic models honestly, and stays quiet about capable ones', () => {
    const withBasic = openBody(
      buildSummaryComment('a/b', 1, [finding], run({
        usedBasicModel: true,
        modelsUsed: [{ role: 'security', model: 'llama3.1:8b', capability: 'basic' }],
      })),
    );
    expect(withBasic).toMatch(/expect shallower security and regression analysis/);
    expect(withBasic).toContain('llama3.1:8b');

    const withGood = buildSummaryComment('a/b', 1, [finding], run({ usedBasicModel: false }));
    expect(withGood).not.toMatch(/expect shallower security/);
  });

  it('renders the private score nowhere — only the tier label appears', () => {
    const s = buildSummaryComment('a/b', 1, [finding], run({}));
    expect(s).toMatch(/Blocker/);
    expect(s).not.toMatch(/score.*25|impact.*9/i);
  });
});

// Teach mode is still declared on the PR — the author should know why one
// comment reads like a lesson and another does not — inside the collapsed run
// details, with the rest of the run's housekeeping. The bar is a repo-wide
// calibration number that ships in config/scoring.json; no finding's score
// moves into the open, collapsed or otherwise.
describe('teach mode in the published summary', () => {
  const taught = run({ teach: { below: 60, eligible: 3, taught: 2, fallback: 1 } });

  it('names the bar and what it produced', () => {
    const s = buildSummaryComment('a/b', 1, [finding], taught);
    expect(s).toMatch(/Teach mode/i);
    expect(s).toContain('60/100');
    expect(s).toMatch(/2 .*explained/);
    expect(s).toMatch(/1 .*terse/);
  });

  it('still leaks no per-finding score', () => {
    const s = buildSummaryComment('a/b', 1, [finding], taught);
    expect(s).not.toMatch(/score.*25|impact.*9/i);
  });

  it('says nothing when teach mode was off', () => {
    expect(buildSummaryComment('a/b', 1, [finding], run({}))).not.toMatch(/teach/i);
  });

  it('says nothing when teach mode found nothing to explain', () => {
    const empty = buildSummaryComment('a/b', 1, [finding], run({ teach: { below: 60, eligible: 0, taught: 0, fallback: 0 } }));
    expect(empty).not.toMatch(/teach/i);
  });
});
