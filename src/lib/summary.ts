import { capTitle } from './format.js';
import type { RunSummary, Tier, VerifiedFinding } from './types.js';

export const SUMMARY_MARKER = '<!-- heimdall:summary -->';

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;

export function computeVerdict(counts: Record<Tier, number>): string {
  if (counts.blocker > 0)
    return `❌ Needs work — ${plural(counts.blocker, 'blocker')}${counts.major ? `, ${plural(counts.major, 'major')}` : ''}`;
  if (counts.major > 0) return `⚠️ Needs work — ${plural(counts.major, 'major')}`;
  if (counts.minor > 0) return `🟡 Comment only — ${plural(counts.minor, 'minor')}, nothing blocking`;
  if (counts.nit > 0) return `🔵 Nits only — author's discretion`;
  return '✅ No findings — all specialists and gap-checks came back clean';
}

export function tierIcon(tier: Tier): string {
  return { blocker: '💀', major: '🔴', minor: '🟡', nit: '🔵' }[tier];
}

export function tierLabel(tier: Tier): string {
  return { blocker: 'Blocker', major: 'Major', minor: 'Minor', nit: 'Nit' }[tier];
}

/**
 * Everything the run must declare but the reader does not need up front: the
 * coverage table, the gap-check list, the files no specialist flagged, the files
 * that were never deeply reviewed. Collapsed, never deleted — a disclosure
 * nobody has to read is still a disclosure.
 */
export function buildRunDetails(run: RunSummary): string {
  const lines: string[] = [];
  lines.push('<details>');
  lines.push(
    `<summary>Run details — ${plural(run.coverage.length, 'specialist')} · ` +
      `${plural(run.gaps.length, 'file')} gap-checked · ` +
      `${plural(run.notReviewed.length, 'file')} not deeply reviewed</summary>`,
  );
  lines.push('');

  if (run.coverage.length) {
    lines.push('| specialist | status | model | tier¹ | findings | dropped² |');
    lines.push('|---|---|---|---|---|---|');
    for (const c of run.coverage) {
      lines.push(`| ${c.agent} | ${c.status} | \`${c.model}\` | ${c.capability} | ${c.findings} | ${c.dropped} |`);
    }
    lines.push('');
    lines.push('¹ declared model capability · ² candidates the second pass could not verify against real code (deleted, not posted)');
    lines.push('');
  } else {
    lines.push('No specialist completed this run.');
    lines.push('');
  }

  if (run.gaps.length) {
    const files = run.gaps
      .map((g) => `\`${g.file}\` ${g.clean ? 'clean' : `⚠️ ${g.note ?? 'flagged by gap-check'}`}`)
      .join(' · ');
    lines.push(`**Gap-checked, no specialist flagged them** — ${files}`);
    lines.push('');
  }

  if (run.notReviewed.length) {
    // Reasons carry their own parentheses ("over per-file cap (412 changed
    // lines)"), so the file and its reason are joined by a dash, not brackets.
    const files = run.notReviewed.map((n) => `\`${n.file}\` — ${n.reason}`).join(' · ');
    lines.push(`**Not deeply reviewed** — ${files}`);
    lines.push('');
  }

  // What the run cost and what teach mode did are run housekeeping: declared in
  // full, one line each, behind the same click as the coverage table.
  const budget = run.budgetUsd > 0 ? `LLM budget: $${run.spentUsd.toFixed(3)} of $${run.budgetUsd.toFixed(2)}.` : '';
  // Only when teach mode had something to explain: an author reading a review
  // that changed nothing should not have to wonder what changed.
  const t = run.teach;
  const teach = t && t.eligible > 0
    ? `Teach mode: ${plural(t.taught, 'finding')} under ${t.below}/100 explained in full, ${t.fallback} kept the terse comment.`
    : '';
  for (const note of [budget, teach]) if (note) lines.push(note);
  if (budget || teach) lines.push('');

  lines.push('</details>');
  return lines.join('\n');
}

/**
 * The pinned summary comment, top to bottom: verdict, findings, the caveats that
 * change how much to trust them, the collapsed run disclosures, one advisory
 * line. Short enough to read in one glance; nothing declared is missing.
 */
export function buildSummaryComment(
  ctxRepo: string,
  prNumber: number,
  findings: VerifiedFinding[],
  run: RunSummary,
  /** must match the event the review was posted with — blockers gate */
  requestChanges = run.counts.blocker > 0,
): string {
  const lines: string[] = [];
  lines.push(SUMMARY_MARKER);
  lines.push(`## 🛰️ Heimdall review — \`${ctxRepo}\` · PR #${prNumber}`);
  lines.push('');
  lines.push(`**Verdict:** ${run.verdict}`);
  lines.push('');

  if (findings.length) {
    lines.push('### Findings');
    lines.push('');
    lines.push(
      findings.length === 1
        ? '1 finding — it is an inline comment on the diff.'
        : `${plural(findings.length, 'finding')} — each one is an inline comment on the diff.`,
    );
    lines.push('');
    const order: Tier[] = ['blocker', 'major', 'minor', 'nit'];
    for (const t of order) {
      const fs = findings.filter((f) => f.tier === t);
      if (!fs.length) continue;
      lines.push(`**${tierIcon(t)} ${tierLabel(t)} — ${fs.length}**`);
      for (const f of fs) {
        const tags = f.mergedAgents.length > 1 ? ` _[${f.mergedAgents.join(' + ')}]_` : '';
        const q = f.status === 'question' ? ' _(question)_' : '';
        lines.push(`- \`${f.file}:${f.line}\` — ${capTitle(f.title)}${tags}${q}`);
      }
      lines.push('');
    }
  }

  // Risk caveats stay in the open: they change how much to trust what is above
  // them, so hiding one behind a click would be hiding the honest part.
  if (!run.requirementsVerified) {
    lines.push(
      '⚠️ Requirements unverified — no linked issue found. The requirements check ran against the PR description only; link it with `Closes #N` for a real requirements pass.',
    );
    lines.push('');
  }
  if (run.contextTruncated) {
    lines.push('⚠️ Context was truncated to fit the model window — file coverage is partial.');
    lines.push('');
  }
  if (run.usedBasicModel) {
    const models = [...new Set(run.modelsUsed.filter((m) => m.capability === 'basic').map((m) => m.model))];
    lines.push(
      `⚠️ Models used: ${models.map((m) => '`' + m + '` (basic)').join(', ')} — expect shallower security and regression analysis; a human pass on the flagged files is recommended.`,
    );
    lines.push('');
  }

  lines.push(buildRunDetails(run));
  lines.push('');

  // The one line that says what the comment is: advisory, never an approval, and
  // a blocker this run posted is a request for changes, not a gate.
  lines.push(
    requestChanges
      ? '_Heimdall is advisory: it never approves. This run **requests changes** — blockers must be resolved before merge. Humans merge._'
      : '_Heimdall is advisory: it never approves and never gates. Humans merge._',
  );

  return lines.join('\n');
}
