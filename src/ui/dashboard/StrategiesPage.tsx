import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { cloneStrategy, createCustomStrategy } from '../../core/rules/presets';
import { canonicalExpr } from '../../core/rules/signature';
import { validateStrategy, validationMessage } from '../../core/rules/validate';
import { LIMITS } from '../../shared/constants';
import { type MessageKey, type MessageParams, translate } from '../../shared/i18n';
import type { StrategyPreview } from '../../shared/messages';
import type { StateSnapshot, Strategy } from '../../shared/types';
import { ApiError, messageOf, send } from '../api';
import { Banner } from '../components/Banner';
import { Button } from '../components/Button';
import { useLocale } from '../i18n';
import { newCondition, newGroup } from './expr-edit';
import { quickToggleDisabled, toggleQuickId } from './quick-cleanup';
import { RuleEditor } from './RuleEditor';
import { strategyDisplayName } from './strategy-name';
import { type StrategyCardTagGroup, strategyCardSummary } from './strategy-summary';
import { setStrategiesDirty } from './unsaved';

const newId = () => crypto.randomUUID();

const STACKED_LAYOUT = '(max-width: 980px)'; // keep in sync with .strategy-layout in dashboard.css
const SCROLL_GUTTER = 16;

type ScrollRange = { lo: number; hi: number };

function editorTopOffset(list: HTMLElement, card: HTMLElement): number {
  // In the stacked layout the editor sits below the list, so aligning it with
  // the selected card would only add an empty gap.
  if (window.matchMedia(STACKED_LAYOUT).matches) return 0;
  return Math.max(0, card.getBoundingClientRect().top - list.getBoundingClientRect().top);
}

function visibleRange(element: HTMLElement, viewport: number, scrollY: number): ScrollRange | null {
  const rect = element.getBoundingClientRect();
  const available = viewport - SCROLL_GUTTER * 2;
  if (rect.height > available) return null;
  return {
    lo: scrollY + rect.bottom - (viewport - SCROLL_GUTTER),
    hi: scrollY + rect.top - SCROLL_GUTTER,
  };
}

/**
 * Scroll position that reveals the selected card and the editor. Prefer the
 * smallest movement; if both cannot fit, keep the editor fully visible.
 */
function initialScrollTop(editor: HTMLElement | null, card: HTMLElement): number {
  const viewport = window.innerHeight;
  const scrollY = window.scrollY;
  const maxScroll = Math.max(0, document.documentElement.scrollHeight - viewport);

  const editorRange = editor ? visibleRange(editor, viewport, scrollY) : null;
  const cardRange = visibleRange(card, viewport, scrollY);
  const both =
    editorRange && cardRange
      ? { lo: Math.max(editorRange.lo, cardRange.lo), hi: Math.min(editorRange.hi, cardRange.hi) }
      : null;

  let target: number;
  if (both && both.lo <= both.hi) {
    target = Math.min(Math.max(scrollY, both.lo), both.hi);
  } else if (editorRange && editorRange.lo <= editorRange.hi) {
    target = Math.min(Math.max(scrollY, editorRange.lo), editorRange.hi);
  } else {
    // The editor is taller than the viewport: start at its top.
    const rect = (editor ?? card).getBoundingClientRect();
    target = scrollY + rect.top - SCROLL_GUTTER;
  }

  // If the editor itself fits in the viewport but the preferred 16px gutter
  // pushes it past the bottom, fall back to centering it with a tighter margin.
  if (editor) {
    const rect = editor.getBoundingClientRect();
    const top = rect.top - (target - scrollY);
    const bottom = top + rect.height;
    if (rect.height <= viewport && (top < 0 || bottom > viewport)) {
      const margin = Math.max(0, Math.floor((viewport - rect.height) / 2));
      target = scrollY + rect.top - margin;
    }
  }

  return Math.min(maxScroll, Math.max(0, target));
}

const TAG_GROUP_KEYS = {
  together: 'summary.groupTogether',
  exclude: 'summary.groupExclude',
  branch: 'summary.groupBranch',
} as const satisfies Record<StrategyCardTagGroup['label'], MessageKey>;

export function StrategiesPage() {
  const locale = useLocale();
  const tr = (key: MessageKey, params: MessageParams = {}) => translate(locale, key, params);
  const [state, setState] = useState<StateSnapshot | null>(null);
  const [editing, setEditing] = useState<Strategy | null>(null);
  const [preview, setPreview] = useState<StrategyPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [quickSaving, setQuickSaving] = useState(false);
  const [activatingId, setActivatingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Strategy | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const listRef = useRef<HTMLDivElement | null>(null);
  const selectedCardRef = useRef<HTMLDivElement | null>(null);
  const editorRef = useRef<HTMLDivElement | null>(null);
  const scrollOnNextSelection = useRef(false);
  const initialScrollPending = useRef(true);
  const draftStart = useRef<{ name: string; expression: string } | null>(null);
  const [editorOffset, setEditorOffset] = useState(0);

  async function load() {
    try {
      const next = await send<StateSnapshot>({ type: 'state.get' });
      setState(next);
      setEditing((current) => {
        if (!current) return next.activeStrategy;
        if (!current.id) return current;
        return next.strategies.find((strategy) => strategy.id === current.id) ?? next.activeStrategy;
      });
      setError(null);
    } catch (error) {
      setError(messageOf(error));
    }
  }

  useEffect(() => {
    void load();
  }, []);

  useEffect(() => {
    if (!editing || editing.builtin) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      void send<StrategyPreview>({ type: 'strategy.preview', strategy: editing })
        .then((next) => {
          if (cancelled) return;
          setPreview(next);
          setError(null);
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          setPreview(null);
          setError(error instanceof ApiError && error.code === 'INVALID_EXPRESSION' ? null : messageOf(error));
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [editing]);

  const startNew = () => {
    if (!confirmDiscard()) return;
    const expression = newGroup('all', newId(), newCondition(newId()));
    const next = createCustomStrategy(tr('strategies.newName'), expression, Date.now(), '');
    draftStart.current = { name: next.name.trim(), expression: canonicalExpr(next.expression) };
    scrollOnNextSelection.current = true;
    setEditing(next);
    setPreview(null);
    setPreviewOpen(false);
    setError(null);
    setNotice(null);
  };

  const duplicate = (strategy: Strategy) => {
    if (!confirmDiscard()) return;
    scrollOnNextSelection.current = true;
    const name = tr('strategies.copyName', { name: strategyDisplayName(strategy, locale) });
    const next = cloneStrategy(strategy, Date.now(), '', name);
    draftStart.current = { name: next.name.trim(), expression: canonicalExpr(next.expression) };
    setEditing(next);
    setPreview(null);
    setPreviewOpen(false);
    setError(null);
    setNotice(null);
  };

  const selectStrategy = (strategy: Strategy) => {
    if (editing?.id === strategy.id) return;
    if (!confirmDiscard()) return;
    draftStart.current = null;
    scrollOnNextSelection.current = true;
    setEditing(strategy);
    setPreview(null);
    setPreviewOpen(false);
    setError(null);
    setNotice(null);
  };

  const cancelDraft = () => {
    draftStart.current = null;
    scrollOnNextSelection.current = true;
    setEditing(state?.activeStrategy ?? null);
    setPreview(null);
    setPreviewOpen(false);
    setError(null);
    setNotice(null);
  };

  const save = async () => {
    if (!editing) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await send<Strategy>({
        type: 'strategy.save',
        strategy: editing,
        previewSignature: preview?.signature,
      });
      draftStart.current = null;
      setEditing(saved);
      setPreview(null);
      setPreviewOpen(false);
      await load();
      setNotice(tr('strategies.saved'));
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setSaving(false);
    }
  };

  const activate = async (id: string) => {
    if (activatingId) return;
    setError(null);
    setNotice(null);
    setActivatingId(id);
    try {
      await send({ type: 'strategy.activate', id });
      await load();
      setNotice(tr('strategies.activated'));
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setActivatingId(null);
    }
  };

  const saveAndActivate = async () => {
    if (!editing) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const saved = await send<Strategy>({
        type: 'strategy.save',
        strategy: editing,
        previewSignature: preview?.signature,
      });
      await send({ type: 'strategy.activate', id: saved.id });
      draftStart.current = null;
      setEditing(saved);
      setPreview(null);
      setPreviewOpen(false);
      await load();
      setNotice(tr('strategies.activated'));
    } catch (error) {
      setError(messageOf(error));
    } finally {
      setSaving(false);
    }
  };

  const toggleQuick = async (id: string, enabled: boolean) => {
    if (quickSaving) return;
    const current = state?.settings.quickStrategyIds ?? [];
    const next = toggleQuickId(current, id, enabled, quickLimit, activeQuickId);
    if (!next) {
      setError(tr('strategies.quickLimit', { max: quickLimit }));
      return;
    }
    setError(null);
    setQuickSaving(true);
    setState((prev) => (prev ? { ...prev, settings: { ...prev.settings, quickStrategyIds: next } } : prev));
    try {
      const saved = await send<string[]>({ type: 'quick.set', ids: next });
      setState((prev) => (prev ? { ...prev, settings: { ...prev.settings, quickStrategyIds: saved } } : prev));
    } catch (error) {
      setState((prev) => (prev ? { ...prev, settings: { ...prev.settings, quickStrategyIds: current } } : prev));
      setError(messageOf(error));
    } finally {
      setQuickSaving(false);
    }
  };

  const remove = async (id: string) => {
    setDeleteTarget(null);
    setError(null);
    setNotice(null);
    try {
      await send({ type: 'strategy.delete', id });
      await load();
      setNotice(tr('strategies.deleted'));
    } catch (error) {
      setError(messageOf(error));
    }
  };

  const validation = editing && state ? validateStrategy(editing, state.capabilities) : null;
  const strategies = state?.strategies ?? [];
  const quickLimit = state?.settings.quickCleanupLimit ?? LIMITS.maxQuickStrategies;
  const activeQuickId = state?.activeStrategy.id;
  const visibleStrategies = editing && !editing.id ? [...strategies, editing] : strategies;
  const persistedEditing = editing ? strategies.find((strategy) => strategy.id === editing.id) : undefined;
  const unchanged =
    editing !== null &&
    persistedEditing !== undefined &&
    !editing.builtin &&
    editing.name.trim() === persistedEditing.name &&
    canonicalExpr(editing.expression) === canonicalExpr(persistedEditing.expression);
  const activeUnchanged = unchanged && state !== null && editing?.id === state.activeStrategy.id;
  const draftChanged =
    editing !== null &&
    !editing.id &&
    draftStart.current !== null &&
    (editing.name.trim() !== draftStart.current.name ||
      canonicalExpr(editing.expression) !== draftStart.current.expression);
  const dirty = editing !== null && !editing.builtin && (editing.id ? !unchanged : draftChanged);
  const nameIssue = validation?.issues.find((issue) => issue.code === 'BAD_NAME');
  const ruleIssue = validation?.issues.find((issue) => issue.code !== 'BAD_NAME');

  function confirmDiscard(): boolean {
    if (!dirty) return true;
    return window.confirm(tr('strategies.discardConfirm'));
  }

  useEffect(() => {
    setStrategiesDirty(dirty);
    return () => setStrategiesDirty(false);
  }, [dirty]);

  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  useEffect(() => {
    if (!deleteTarget) return;
    requestAnimationFrame(() => document.getElementById('strategy-delete-confirm')?.focus());
  }, [deleteTarget]);

  useEffect(() => {
    setPreviewOpen(false);
  }, [preview?.signature]);

  useLayoutEffect(() => {
    const list = listRef.current;
    const card = selectedCardRef.current;
    if (!list || !card) {
      setEditorOffset(0);
      return;
    }

    setEditorOffset(editorTopOffset(list, card));

    const selectedByUser = scrollOnNextSelection.current;
    const initialLoad = initialScrollPending.current;
    if (!selectedByUser && !initialLoad) return;

    scrollOnNextSelection.current = false;
    initialScrollPending.current = false;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const behavior: ScrollBehavior = reduceMotion ? 'auto' : 'smooth';
    requestAnimationFrame(() => {
      if (!card.isConnected || selectedCardRef.current !== card) return;
      if (initialLoad) {
        // Entering the page reveals the active card together with its editor
        // instead of only the card. User selections still align to the top.
        const top = initialScrollTop(editorRef.current, card);
        if (Math.abs(top - window.scrollY) >= 1) {
          window.scrollTo({ top, behavior });
        }
        return;
      }
      card.scrollIntoView({ block: 'start', inline: 'nearest', behavior });
    });
  }, [editing?.id, visibleStrategies.length]);

  useEffect(() => {
    const update = () => {
      const list = listRef.current;
      const card = selectedCardRef.current;
      if (!list || !card) return;
      setEditorOffset(editorTopOffset(list, card));
    };
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);

  return (
    <section class="page">
      <header class="page-head">
        <div>
          <h2>{tr('strategies.title')}</h2>
          <p class="muted">{tr('strategies.subtitle')}</p>
        </div>
        <Button variant="primary" onClick={startNew} data-testid="new-strategy">
          {tr('strategies.create')}
        </Button>
      </header>

      {error && <Banner tone="error">{error}</Banner>}

      {(state?.settings.quickStrategyIds.length ?? 0) >= quickLimit && (
        <p class="muted small" id="quick-cleanup-hint">
          {tr('strategies.quickLimit', { max: quickLimit })}
        </p>
      )}

      {deleteTarget && (
        <div
          class="strategy-confirm"
          role="alert"
          onKeyDown={(event) => {
            if (event.key === 'Escape') setDeleteTarget(null);
          }}
        >
          <p>
            {tr('strategies.deleteConfirm', {
              name: strategyDisplayName(deleteTarget, locale),
            })}
          </p>
          <div class="row">
            <Button
              id="strategy-delete-confirm"
              variant="danger"
              onClick={() => void remove(deleteTarget.id)}
              data-testid="strategy-delete-confirm"
            >
              {tr('strategies.delete')}
            </Button>
            <Button onClick={() => setDeleteTarget(null)} data-testid="strategy-delete-cancel">
              {tr('common.cancel')}
            </Button>
          </div>
        </div>
      )}

      <div class="strategy-layout">
        <div class="strategy-list" ref={listRef}>
          {visibleStrategies.map((strategy) => {
            const draft = !strategy.id;
            const active = state?.activeStrategy.id === strategy.id;
            const selected = editing?.id === strategy.id;
            const title = draft
              ? strategy.name.trim() || tr('strategies.unnamed')
              : strategyDisplayName(strategy, locale);
            const summary = strategyCardSummary(strategy.expression, locale);
            const quickIds = state?.settings.quickStrategyIds ?? [];
            const isQuick = quickIds.includes(strategy.id);
            const quickBlocked = quickToggleDisabled(quickIds, strategy.id, quickSaving, quickLimit, activeQuickId);
            return (
              <div
                class={`strategy-card${selected ? ' selected' : ''}${draft ? ' draft' : ''}`}
                key={draft ? 'draft' : strategy.id}
                data-testid={draft ? 'strategy-card-draft' : `strategy-card-${strategy.id}`}
                title={summary.full}
                ref={selected ? selectedCardRef : undefined}
              >
                {!draft && (
                  <button
                    type="button"
                    class="strategy-card-hitbox"
                    aria-pressed={selected}
                    aria-label={tr('strategies.select', { name: strategyDisplayName(strategy, locale) })}
                    onClick={() => selectStrategy(strategy)}
                  />
                )}
                <div class="strategy-card-content">
                  <div class="strategy-card-head">
                    <strong>{title}</strong>
                    {strategy.builtin && <span class="badge">{tr('strategies.builtin')}</span>}
                    {draft && <span class="badge draft">{tr('strategies.draft')}</span>}
                    {!draft && !active && (
                      <button
                        type="button"
                        class="strategy-quick"
                        aria-pressed={isQuick}
                        aria-label={tr('strategies.quickFor', { name: title })}
                        aria-describedby="quick-cleanup-hint"
                        disabled={quickBlocked}
                        title={quickBlocked ? tr('strategies.quickLimit', { max: quickLimit }) : undefined}
                        data-testid={`strategy-quick-${strategy.id}`}
                        onClick={() => void toggleQuick(strategy.id, !isQuick)}
                      >
                        <span aria-hidden="true">{isQuick ? '✓' : '+'}</span>
                        {tr('strategies.quick')}
                      </button>
                    )}
                  </div>
                  <div class="strategy-card-summary">
                    <p class="strategy-card-primary">{summary.primary}</p>
                    {summary.groups.map((group) => (
                      <div class="strategy-card-tags" key={group.label}>
                        <span class="strategy-card-tag-label">{tr(TAG_GROUP_KEYS[group.label])}</span>
                        {group.tags.map((tag, index) => (
                          <span class="strategy-tag" key={`${group.label}-${index}`}>
                            {tag}
                          </span>
                        ))}
                        {group.hidden > 0 && <span class="strategy-tag strategy-tag-more">+{group.hidden}</span>}
                      </div>
                    ))}
                  </div>
                  {!draft && (
                    <div class="row strategy-card-actions">
                      <Button
                        class={active ? 'btn-active' : ''}
                        disabled={active || activatingId !== null}
                        onClick={active ? undefined : () => void activate(strategy.id)}
                        data-testid={`strategy-activate-${strategy.id}`}
                      >
                        {active
                          ? tr('strategies.active')
                          : activatingId === strategy.id
                            ? tr('strategies.enabling')
                            : tr('strategies.enable')}
                      </Button>
                      <Button onClick={() => duplicate(strategy)} data-testid={`strategy-duplicate-${strategy.id}`}>
                        {tr('strategies.copy')}
                      </Button>
                      {!strategy.builtin && !active && (
                        <Button
                          variant="danger"
                          onClick={() => setDeleteTarget(strategy)}
                          data-testid={`strategy-delete-${strategy.id}`}
                        >
                          {tr('strategies.delete')}
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        {editing && state ? (
          <div class="editor-panel" ref={editorRef} style={{ marginTop: `${editorOffset}px` }}>
            <div class="editor-head">
              <label class="strategy-name-field" for="strategy-name">
                <span class="strategy-name-label">{tr('strategies.name')}</span>
                <input
                  id="strategy-name"
                  class="input"
                  value={strategyDisplayName(editing, locale)}
                  disabled={editing.builtin}
                  aria-invalid={nameIssue ? 'true' : undefined}
                  aria-describedby={nameIssue ? 'strategy-name-error' : undefined}
                  onInput={(event) => {
                    setError(null);
                    setNotice(null);
                    setEditing({ ...editing, name: (event.currentTarget as HTMLInputElement).value });
                  }}
                />
                {nameIssue && (
                  <span class="field-error" id="strategy-name-error" role="alert">
                    {validationMessage(nameIssue, locale)}
                  </span>
                )}
              </label>
              {dirty && <span class="strategy-unsaved">{tr('strategies.unsaved')}</span>}
              <span class="grow" />
              {editing.builtin && <span class="badge">{tr('strategies.readOnly')}</span>}
            </div>

            <RuleEditor
              expression={editing.expression}
              capabilities={state.capabilities}
              disabled={editing.builtin}
              issues={validation?.issues ?? []}
              onChange={(expression) => {
                setError(null);
                setNotice(null);
                setEditing({ ...editing, expression });
                setPreview(null);
                setPreviewOpen(false);
              }}
            />

            <div class="editor-foot">
              {ruleIssue && <Banner tone="error">{validationMessage(ruleIssue, locale)}</Banner>}
              {notice && (
                <output class="strategy-notice" aria-live="polite">
                  {notice}
                </output>
              )}
              {preview && (
                <div class="preview-status" data-testid="rule-preview-count">
                  <button
                    type="button"
                    class="preview-trigger"
                    aria-expanded={previewOpen}
                    aria-controls="strategy-preview-sample"
                    aria-describedby={previewOpen ? 'strategy-preview-sample' : undefined}
                    onClick={() => setPreviewOpen((open) => !open)}
                    onKeyDown={(event) => {
                      if (event.key === 'Escape') setPreviewOpen(false);
                    }}
                  >
                    {tr('strategies.preview', {
                      count: preview.matched,
                      total: preview.totalManagedTabs,
                    })}
                  </button>
                  {preview.protectedSkipped > 0 && (
                    <span class="preview-protected" data-testid="rule-preview-protected">
                      {tr('strategies.protectedSkipped', { count: preview.protectedSkipped })}
                    </span>
                  )}
                  <div
                    class={`preview-sample${previewOpen ? ' open' : ''}`}
                    id="strategy-preview-sample"
                    role="tooltip"
                    data-testid="rule-preview-sample"
                  >
                    <strong>{tr('strategies.matches')}</strong>
                    {preview.sample.length > 0 ? (
                      <ul class="preview-sample-list">
                        {preview.sample.map((tab) => (
                          <li key={tab.tabId}>
                            <span class="preview-sample-title">{tab.title.trim() || tab.url}</span>
                            <span class="preview-sample-url">{tab.url}</span>
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <p class="preview-sample-note">{tr('strategies.noMatches')}</p>
                    )}
                    {preview.matched > preview.sample.length && (
                      <p class="preview-sample-note">
                        {tr('strategies.sampleLimit', { count: preview.sample.length })}
                      </p>
                    )}
                  </div>
                </div>
              )}
              {!editing.builtin && (
                <div class="row">
                  <Button
                    variant="primary"
                    disabled={saving || unchanged || !validation?.valid}
                    onClick={() => void save()}
                    data-testid="save-strategy"
                  >
                    {saving ? tr('common.saving') : tr('common.save')}
                  </Button>
                  <Button
                    disabled={saving || activeUnchanged || !preview || !validation?.valid}
                    onClick={() => void saveAndActivate()}
                    data-testid="activate-strategy"
                  >
                    {tr('strategies.saveEnable')}
                  </Button>
                  {!editing.id && (
                    <Button disabled={saving} onClick={cancelDraft} data-testid="cancel-strategy">
                      {tr('strategies.cancelCreate')}
                    </Button>
                  )}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div class="editor-panel editor-placeholder" ref={editorRef}>
            <p class="muted">{tr('strategies.selectPrompt')}</p>
          </div>
        )}
      </div>
    </section>
  );
}
