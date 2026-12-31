import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Clock, CornerDownLeft, Database, Loader2, Search, X } from 'lucide-react';
import { getAiSearchState, subscribeAiSearch } from '../core/aiSearch';
import { useI18n } from '../core/i18n';

const RECENT_SEARCHES_KEY = 'pelagic_recent_searches_v1';
const MAX_STORED_RECENT = 100;
const MAX_VISIBLE_RECENT = 8;

function loadRecentSearches(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_SEARCHES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
      .slice(0, MAX_STORED_RECENT);
  } catch {
    return [];
  }
}

function saveRecentSearches(items: string[]): void {
  try {
    window.localStorage.setItem(
      RECENT_SEARCHES_KEY,
      JSON.stringify(items.slice(0, MAX_STORED_RECENT))
    );
  } catch {
    // ignore storage errors
  }
}

export function clearStoredRecentSearches(): void {
  saveRecentSearches([]);
  window.dispatchEvent(new CustomEvent('pelagic-recent-cleared'));
}

interface SearchBarProps {
  inputRef: React.RefObject<HTMLInputElement | null>;
  committedQuery: string;
  isSearching: boolean;
  totalPhotoCount: number;
  hasPhotos: boolean;
  onCommit: (value: string) => void;
  onClear: () => void;
  onToggleAiIndexing: (isCurrentlyIndexing: boolean) => void;
}

export const SearchBar: React.FC<SearchBarProps> = ({
  inputRef,
  committedQuery,
  isSearching,
  totalPhotoCount,
  hasPhotos,
  onCommit,
  onClear,
  onToggleAiIndexing,
}) => {
  const { t } = useI18n();
  const aiSearchState = useSyncExternalStore(subscribeAiSearch, getAiSearchState, getAiSearchState);
  const [draft, setDraft] = useState(committedQuery);
  const [open, setOpen] = useState(false);
  const [recent, setRecent] = useState<string[]>(() => loadRecentSearches());
  const [activeIdx, setActiveIdx] = useState(-1);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setDraft(committedQuery);
  }, [committedQuery]);

  useEffect(() => {
    const onCleared = () => setRecent([]);
    window.addEventListener('pelagic-recent-cleared', onCleared);
    return () => window.removeEventListener('pelagic-recent-cleared', onCleared);
  }, []);

  const trimmedDraft = draft.trim();
  const isDirty = trimmedDraft !== committedQuery.trim();

  // Close popover on outside click
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [open]);

  const suggestions = useMemo(() => {
    if (!trimmedDraft) return [];
    const lower = trimmedDraft.toLowerCase();
    const recentMatches = recent.filter(
      (r) => r.toLowerCase().includes(lower) && r.toLowerCase() !== lower
    );
    return recentMatches.slice(0, 7).map((text) => ({ text, kind: 'recent' as const }));
  }, [trimmedDraft, recent]);

  // Reset highlight index when list changes
  useEffect(() => {
    setActiveIdx(-1);
  }, [trimmedDraft, open]);

  const recordRecent = (term: string) => {
    const clean = term.trim();
    if (!clean) return;
    setRecent((prev) => {
      const next = [clean, ...prev.filter((x) => x !== clean)].slice(0, MAX_STORED_RECENT);
      saveRecentSearches(next);
      return next;
    });
  };

  const removeRecent = (term: string) => {
    setRecent((prev) => {
      const next = prev.filter((x) => x !== term);
      saveRecentSearches(next);
      return next;
    });
  };

  const clearRecent = () => {
    setRecent([]);
    saveRecentSearches([]);
  };

  const executeCommit = (value: string) => {
    const clean = value.trim();
    if (clean) recordRecent(clean);
    onCommit(clean);
    setOpen(false);
    setActiveIdx(-1);
  };

  const visibleRecent = useMemo(() => recent.slice(0, MAX_VISIBLE_RECENT), [recent]);

  const navItems = trimmedDraft ? suggestions.map((s) => s.text) : visibleRecent;

  const showPopover = open && (trimmedDraft ? suggestions.length > 0 : visibleRecent.length > 0);

  return (
    <div
      ref={containerRef}
      className="absolute left-1/2 -translate-x-1/2 flex items-center pelagic-no-drag z-40"
    >
      <div className="relative flex items-center w-[320px] max-w-[32vw]">
        {isSearching || aiSearchState.searching ? (
          <Loader2 className="w-3.5 h-3.5 text-[#7fb2ec] animate-spin absolute left-2.5 pointer-events-none" />
        ) : (
          <button
            type="button"
            onClick={() => executeCommit(draft)}
            className={`absolute left-2 p-0.5 cursor-pointer transition-colors ${
              isDirty && trimmedDraft
                ? 'text-[#7fb2ec] hover:text-[#a8cff8]'
                : 'text-slate-500 hover:text-slate-200'
            }`}
            title={t('検索を実行 (Enter)', 'Search (Enter)')}
          >
            <Search className="w-3.5 h-3.5" />
          </button>
        )}

        <input
          ref={inputRef}
          type="text"
          value={draft}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setDraft(e.target.value);
            if (!open) setOpen(true);
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown' && navItems.length > 0) {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              setOpen(true);
              setActiveIdx((prev) => (prev + 1) % navItems.length);
              return;
            }
            if (e.key === 'ArrowUp' && navItems.length > 0) {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              setOpen(true);
              setActiveIdx((prev) => (prev <= 0 ? navItems.length - 1 : prev - 1));
              return;
            }
            if (e.key === 'Enter') {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              e.preventDefault();
              if (open && activeIdx >= 0 && activeIdx < navItems.length) {
                executeCommit(navItems[activeIdx]);
              } else {
                executeCommit(draft);
              }
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              if (open) {
                setOpen(false);
                setActiveIdx(-1);
              } else if (draft || committedQuery) {
                onClear();
              } else {
                e.currentTarget.blur();
              }
            }
          }}
          placeholder={t('検索', 'Search')}
          className="w-full h-[26px] pl-8 pr-16 rounded-md bg-[#141c2a]/90 border border-white/[0.08] text-[11.5px] text-slate-200 placeholder-slate-500 outline-none focus:border-[#5b9bd5]/60 focus:bg-[#162033] transition-colors"
        />

        <div className="absolute right-1.5 flex items-center gap-1">
          {isDirty && trimmedDraft && (
            <button
              type="button"
              onClick={() => executeCommit(draft)}
              className="p-0.5 rounded text-[#7fb2ec] hover:text-[#a8cff8] hover:bg-[#5b9bd5]/15 cursor-pointer transition-colors"
              title={t('Enterで検索を確定', 'Press Enter to search')}
            >
              <CornerDownLeft className="w-3 h-3" />
            </button>
          )}
          {(draft || committedQuery) && (
            <button
              type="button"
              onClick={() => {
                setDraft('');
                onClear();
                setOpen(false);
              }}
              className="p-0.5 text-slate-500 hover:text-slate-200 cursor-pointer"
              title={t('クリア (Esc)', 'Clear (Esc)')}
            >
              <X className="w-3 h-3" />
            </button>
          )}
          {hasPhotos && (() => {
            const total = Math.max(totalPhotoCount, aiSearchState.totalToIndex, aiSearchState.indexedCount);
            const remaining = Math.max(0, total - aiSearchState.indexedCount);
            const dbTooltip = aiSearchState.loadingModel
              ? aiSearchState.modelProgress || t('AIモデル読込中...', 'Loading AI model...')
              : aiSearchState.indexing
                ? t(
                    `AI検索インデックス作成中 (${aiSearchState.indexedCount.toLocaleString()} / ${total.toLocaleString()} 枚・残り ${remaining.toLocaleString()} 枚) — クリックで停止`,
                    `Indexing (${aiSearchState.indexedCount.toLocaleString()} / ${total.toLocaleString()}, ${remaining.toLocaleString()} left) — click to pause`
                  )
                : aiSearchState.indexedCount > 0 && remaining === 0
                  ? t(
                      `AI検索インデックス完了 (${aiSearchState.indexedCount.toLocaleString()} / ${total.toLocaleString()} 枚)`,
                      `AI index ready (${aiSearchState.indexedCount.toLocaleString()} / ${total.toLocaleString()} photos)`
                    )
                  : aiSearchState.indexedCount > 0
                    ? t(
                        `AI検索インデックス (${aiSearchState.indexedCount.toLocaleString()} / ${total.toLocaleString()} 枚・残り ${remaining.toLocaleString()} 枚) — クリックで未解析を解析`,
                        `AI index (${aiSearchState.indexedCount.toLocaleString()} / ${total.toLocaleString()}, ${remaining.toLocaleString()} remaining) — click to index`
                      )
                    : t(
                        `AI画像検索インデックスを作成 (全 ${total.toLocaleString()} 枚)`,
                        `Build AI search index (${total.toLocaleString()} photos)`
                      );
            return (
              <div className="relative group/aidb flex items-center">
                <button
                  type="button"
                  aria-label={dbTooltip}
                  onClick={() => onToggleAiIndexing(aiSearchState.indexing)}
                  className={`p-1 -mr-0.5 rounded cursor-pointer transition-colors ${
                    aiSearchState.indexing || aiSearchState.loadingModel
                      ? 'text-[#7fb2ec]'
                      : aiSearchState.indexedCount > 0
                        ? 'text-[#5b9bd5] hover:text-[#7fb2ec]'
                        : 'text-slate-500 hover:text-slate-200'
                  }`}
                >
                  {aiSearchState.indexing || aiSearchState.loadingModel ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Database className="w-3.5 h-3.5" />
                  )}
                </button>
                <div className="pointer-events-none opacity-0 group-hover/aidb:opacity-100 transition-opacity duration-100 absolute right-0 top-full mt-1.5 px-2.5 py-1.5 rounded-md bg-[#111927]/98 border border-[#2a3c56] text-[11px] text-[#e4eef9] whitespace-nowrap shadow-xl z-[70]">
                  {dbTooltip}
                </div>
              </div>
            );
          })()}
        </div>

        {/* Search Suggestions & History Popover */}
        {showPopover && (
          <div className="absolute top-[30px] left-0 right-0 rounded-lg bg-[#101722]/98 border border-white/12 shadow-2xl py-1.5 z-50 text-[11.5px]">
            {trimmedDraft ? (
              <div>
                <div className="px-2.5 py-1 text-[10px] text-slate-500 flex items-center justify-between">
                  <span>{t('検索候補', 'Suggestions')}</span>
                  <span>↑↓ / Enter</span>
                </div>
                {suggestions.map((item, idx) => (
                  <button
                    key={`${item.kind}-${item.text}`}
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      executeCommit(item.text);
                    }}
                    onMouseEnter={() => setActiveIdx(idx)}
                    className={`w-full px-2.5 py-1.5 flex items-center gap-2 text-left cursor-pointer transition-colors ${
                      activeIdx === idx
                        ? 'bg-[#2f6fb5]/25 text-[#d4e6fb]'
                        : 'text-slate-200 hover:bg-white/[0.05]'
                    }`}
                  >
                    <Clock className="w-3 h-3 text-slate-500 shrink-0" />
                    <span className="truncate flex-1">{item.text}</span>
                  </button>
                ))}
              </div>
            ) : (
              <div>
                <div className="px-2.5 py-0.5 text-[10px] text-slate-500 flex items-center justify-between">
                  <span>{t('最近の検索', 'Recent Searches')}</span>
                  <button
                    type="button"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      clearRecent();
                    }}
                    className="text-slate-500 hover:text-slate-300 cursor-pointer"
                  >
                    {t('履歴を消去', 'Clear')}
                  </button>
                </div>
                {visibleRecent.map((item, idx) => (
                  <div
                    key={item}
                    onMouseEnter={() => setActiveIdx(idx)}
                    className={`flex items-center px-2.5 py-1 transition-colors ${
                      activeIdx === idx ? 'bg-[#2f6fb5]/25' : 'hover:bg-white/[0.05]'
                    }`}
                  >
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        executeCommit(item);
                      }}
                      className="flex-1 flex items-center gap-2 text-left text-slate-200 cursor-pointer min-w-0"
                    >
                      <Clock className="w-3 h-3 text-slate-500 shrink-0" />
                      <span className="truncate">{item}</span>
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        removeRecent(item);
                      }}
                      className="p-0.5 text-slate-600 hover:text-slate-300 cursor-pointer"
                      title={t('履歴から削除', 'Remove from history')}
                    >
                      <X className="w-3 h-3" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Subtle live indexing progress badge beside the centered search bar (model loading is shown in the main canvas) */}
      {aiSearchState.indexing && (
        <span className="absolute left-full ml-2 whitespace-nowrap text-[10px] text-[#7fb2ec]/85 tabular-nums pointer-events-none select-none">
          {`${aiSearchState.indexedCount.toLocaleString()} / ${Math.max(
            aiSearchState.totalToIndex,
            aiSearchState.indexedCount
          ).toLocaleString()}`}
        </span>
      )}
    </div>
  );
};
