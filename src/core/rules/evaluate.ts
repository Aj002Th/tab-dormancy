import type {
  Capabilities,
  Evaluation,
  Expr,
  FactValue,
  Operator,
  Strategy,
  TabFacts,
  TraceNode,
} from '../../shared/types';
import { globToRegExp, normalizeDomain } from '../../shared/url';
import { FACT_BY_KEY, isFactAvailable } from './registry';

export type CompiledExpr = (facts: TabFacts) => Evaluation;

type CompiledNode = (facts: TabFacts, trace: TraceNode[]) => boolean;
type CompiledComparison = (actual: FactValue) => boolean;

export function compileExpr(expr: Expr, caps?: Capabilities): CompiledExpr {
  const root = compileNode(expr, caps);
  return (facts) => {
    const trace: TraceNode[] = [];
    return { matched: root(facts, trace), trace };
  };
}

export function evaluateExpr(expr: Expr, facts: TabFacts, caps?: Capabilities): Evaluation {
  return compileExpr(expr, caps)(facts);
}

export function evaluateStrategy(strategy: Strategy, facts: TabFacts, caps?: Capabilities): Evaluation {
  return evaluateExpr(strategy.expression, facts, caps);
}

function compileNode(node: Expr, caps: Capabilities | undefined): CompiledNode {
  if (node.type === 'condition') return compileCondition(node, caps);

  if (node.type === 'not') {
    const child = compileNode(node.child, caps);
    return (facts, trace) => {
      const entry: TraceNode = { nodeId: node.id, type: 'not', result: false, reason: 'not-matched' };
      trace.push(entry);
      entry.result = !child(facts, trace);
      entry.reason = entry.result ? 'matched' : 'not-matched';
      return entry.result;
    };
  }

  const children = node.children.map((child) => compileNode(child, caps));
  const type = node.type;
  return (facts, trace) => {
    const entry: TraceNode = { nodeId: node.id, type, result: false, reason: 'not-matched' };
    trace.push(entry);
    const results = children.map((child) => child(facts, trace));
    entry.result = type === 'all' ? results.every(Boolean) : results.some(Boolean);
    entry.reason = entry.result ? 'matched' : 'not-matched';
    return entry.result;
  };
}

function compileCondition(node: Extract<Expr, { type: 'condition' }>, caps: Capabilities | undefined): CompiledNode {
  const definition = FACT_BY_KEY.get(node.fact);
  const unavailable = !definition || (caps ? !isFactAvailable(definition, caps) : false);
  const comparison = unavailable ? null : compileComparison(node.op, node.value);

  return (facts, trace) => {
    const entry: TraceNode = {
      nodeId: node.id,
      type: 'condition',
      result: false,
      fact: node.fact,
      expected: node.value,
      reason: 'not-matched',
    };
    trace.push(entry);

    if (unavailable || !comparison) {
      entry.reason = 'unsupported';
      return false;
    }

    const actual = facts[node.fact] as FactValue | null | undefined;
    entry.actual = actual ?? null;

    if (actual === null || actual === undefined) {
      entry.reason = 'unknown';
      return false;
    }

    entry.result = comparison(actual);
    entry.reason = entry.result ? 'matched' : 'not-matched';
    return entry.result;
  };
}

function compileComparison(op: Operator, expected: FactValue | undefined): CompiledComparison {
  if (op === 'is') {
    return (actual) => typeof actual === 'boolean' && actual === expected;
  }

  if (op === 'gt' || op === 'gte' || op === 'lt' || op === 'lte' || op === 'eq' || op === 'neq') {
    if (typeof expected !== 'number') return () => false;
    return (actual) => {
      if (typeof actual !== 'number') return false;
      switch (op) {
        case 'gt':
          return actual > expected;
        case 'gte':
          return actual >= expected;
        case 'lt':
          return actual < expected;
        case 'lte':
          return actual <= expected;
        case 'eq':
          return actual === expected;
        case 'neq':
          return actual !== expected;
      }
    };
  }

  if (op === 'inDomainList') {
    if (!Array.isArray(expected)) return () => false;
    const domains = expected.map((pattern) => normalizeDomain(pattern));
    return (actual) => {
      if (typeof actual !== 'string') return false;
      const value = actual.trim().toLowerCase();
      return domains.some((domain) => domain !== null && (value === domain || value.endsWith(`.${domain}`)));
    };
  }

  if (op === 'matchesDomain') {
    if (typeof expected !== 'string') return () => false;
    const domain = normalizeDomain(expected);
    return (actual) => {
      if (typeof actual !== 'string' || domain === null) return false;
      const value = actual.trim().toLowerCase();
      return value === domain || value.endsWith(`.${domain}`);
    };
  }

  if (op === 'matchesGlob') {
    if (typeof expected !== 'string') return () => false;
    const pattern = globToRegExp(expected);
    return (actual) => typeof actual === 'string' && pattern.test(actual);
  }

  if (typeof expected !== 'string') return () => false;
  const right = expected.toLowerCase();
  return (actual) => {
    if (typeof actual !== 'string') return false;
    const left = actual.toLowerCase();
    switch (op) {
      case 'equals':
        return left === right;
      case 'contains':
        return left.includes(right);
      case 'startsWith':
        return left.startsWith(right);
      case 'endsWith':
        return left.endsWith(right);
      default:
        return false;
    }
  };
}
