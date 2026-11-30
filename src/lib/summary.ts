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
    const files = run.notReviewed.map((n) => `\`${n.file}\` (${n.reason})`).join(' · ');
    lines.push(`**Not deeply reviewed** — ${files}`);
    lines.push('');
  }

  lines.push('</details>');
  return lines.join('\n');
}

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
      '⚠️ No linked issue found — the requirements check ran against the PR description only. Link it with `Closes #N` for a real requirements pass.',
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

  const notes: string[] = [];
  if (run.budgetUsd > 0) notes.push(`LLM budget: $${run.spentUsd.toFixed(3)} of $${run.budgetUsd.toFixed(2)} spent.`);
  // Only say it when teach mode had something to explain: an author reading a
  // review that changed nothing should not have to wonder what changed.
  if (run.teach && run.teach.eligible > 0) {
    const t = run.teach;
    notes.push(
      `Teach mode is on: ${t.taught} finding${t.taught === 1 ? '' : 's'} under the bar (${t.below}/100) explained in full — ` +
        `what the code does, why it breaks, how to fix it; ${t.fallback} kept the terse comment.`,
    );
  }
  if (notes.length) {
    lines.push('### Notes');
    for (const n of notes) lines.push(`- ${n}`);
    lines.push('');
  }

  // The one line that says what the comment is: advisory, never an approval, and
  // a blocker this run posted is a request for changes, not a gate.
  lines.push(
    requestChanges
      ? '_Heimdall is advisory: it never approves. This run **requests changes** — blockers must be resolved before merge. Humans merge._'
      : '_Heimdall is advisory: it never approves and never gates. Humans merge._',
  );

  return lines.join('\n');
}
