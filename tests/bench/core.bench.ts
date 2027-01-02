import { bench, describe } from 'vitest';
import { planCleanup } from '../../src/core/cleaner';
import { buildFacts } from '../../src/core/facts';
import { selectExpired } from '../../src/core/retention';
import { evaluateExpr } from '../../src/core/rules/evaluate';
import { DEFAULT_PROTECTED_PATTERNS } from '../../src/shared/constants';
import { makeCoreFixture, makeHistoryFixture, NOW } from './fixtures';

const fixture = makeCoreFixture();
const facts = buildFacts({
  tabs: fixture.tabs,
  windows: fixture.windows,
  groups: fixture.groups,
  now: NOW,
});
const oneTabFacts = facts.get(1);
if (!oneTabFacts) throw new Error('benchmark fixture missing tab facts');
const history = makeHistoryFixture();

describe('core cleanup planning', () => {
  bench('planCleanup (500 tabs, complex strategy, default protections)', () => {
    planCleanup({
      tabs: fixture.tabs,
      windows: fixture.windows,
      groups: fixture.groups,
      strategy: fixture.strategy,
      capabilities: fixture.caps,
      now: NOW,
      protectedPatterns: DEFAULT_PROTECTED_PATTERNS,
    });
  });

  bench('buildFacts (500 tabs)', () => {
    buildFacts({
      tabs: fixture.tabs,
      windows: fixture.windows,
      groups: fixture.groups,
      now: NOW,
    });
  });
});

describe('rule evaluation', () => {
  bench('evaluateExpr (complex strategy, one tab)', () => {
    evaluateExpr(fixture.strategy.expression, oneTabFacts, fixture.caps);
  });
});

describe('history retention', () => {
  bench('selectExpired (5000 summaries)', () => {
    selectExpired(history, NOW, 365, 5_000);
  });
});
