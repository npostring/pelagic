import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { PhotoItem } from '../types/photo';
import {
  findSimilarPhotos,
  getAiSearchState,
  hydrateEmbeddingsFromDb,
  isKnownVisualHint,
  prewarmAiTextModelInBackground,
  runAiSemanticSearch,
  subscribeAiSearch,
} from './aiSearch';
import {
  computeExtCounts,
  filterStructuredCandidates,
  filterTextAndAiCandidates,
  sortAndFilterByExt,
  type CatalogFilter,
} from './catalogQuery';
import { subscribeGeoUpdates } from './geocoder';
import { tLang } from './i18n';
import { matchesMetadataTokens, parseNaturalQuery } from './naturalSearch';
import type { CatalogSortBy, CatalogSortOrder } from './storage';

export interface UseCatalogQueryArgs {
  photos: PhotoItem[];
  activeFilter: CatalogFilter;
  searchQuery: string;
  similarToPhotoKey?: string | null;
  sortBy: CatalogSortBy;
  sortOrder: CatalogSortOrder;
  selectedExts: ReadonlySet<string>;
}

const EMPTY_SCORES = new Map<string, number>();

export function useCatalogQuery({
  photos,
  activeFilter,
  searchQuery,
  similarToPhotoKey = null,
  sortBy,
  sortOrder,
  selectedExts,
}: UseCatalogQueryArgs) {
  const [aiResult, setAiResult] = useState<{ query: string; scores: Map<string, number> }>({
    query: '',
    scores: EMPTY_SCORES,
  });
  const [retryNonce, setRetryNonce] = useState(0);
  const [geoVersion, setGeoVersion] = useState(0);
  const aiState = useSyncExternalStore(subscribeAiSearch, getAiSearchState, getAiSearchState);

  const retryAiSearch = useCallback(() => {
    setAiResult({ query: '', scores: EMPTY_SCORES });
    setRetryNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    // Let the initial catalog paint & thumbnail grid settle smoothly before loading embeddings,
    // then pre-warm the SigLIP 2 text encoder inside a dedicated background Web Worker (0ms UI freeze)!
    let prewarmTimer: number | null = null;
    const timer = window.setTimeout(() => {
      void hydrateEmbeddingsFromDb().then(() => {
        if (getAiSearchState().indexedCount > 0) {
          prewarmTimer = window.setTimeout(() => {
            prewarmAiTextModelInBackground();
          }, 900);
        }
      });
    }, 350);
    return () => {
      window.clearTimeout(timer);
      if (prewarmTimer !== null) window.clearTimeout(prewarmTimer);
    };
  }, []);

  useEffect(() => {
    return subscribeGeoUpdates(() => setGeoVersion((v) => v + 1));
  }, []);

  const { activePhotos, trashedPhotos } = useMemo(() => {
    const active: PhotoItem[] = [];
    const trashed: PhotoItem[] = [];
    for (let i = 0; i < photos.length; i++) {
      const p = photos[i];
      if (p.trashed) trashed.push(p);
      else active.push(p);
    }
    return { activePhotos: active, trashedPhotos: trashed };
  }, [photos]);
  const parsedQuery = useMemo(() => parseNaturalQuery(searchQuery), [searchQuery]);

  const structuredCandidates = useMemo(
    () => filterStructuredCandidates(activePhotos, trashedPhotos, activeFilter, parsedQuery),
    [activePhotos, trashedPhotos, activeFilter, parsedQuery]
  );

  // Instant Image-to-Image visual similarity search (Pinterest / Eagle style)
  const similarScores = useMemo(() => {
    if (!similarToPhotoKey || aiState.indexedCount === 0) return EMPTY_SCORES;
    return findSimilarPhotos(similarToPhotoKey, structuredCandidates, 80);
  }, [similarToPhotoKey, structuredCandidates, aiState.indexedCount]);

  // Multi-token hybrid split (metadata tokens narrow first, visual tokens run through SigLIP 2)
  const { metaNarrowedCandidates, visualQuery, visualTokens } = useMemo(() => {
    void geoVersion;
    if (similarToPhotoKey) {
      return {
        metaNarrowedCandidates: structuredCandidates,
        visualQuery: '',
        visualTokens: [] as string[],
      };
    }
    const tokens = parsedQuery.textTokens;
    if (tokens.length === 0) {
      return {
        metaNarrowedCandidates: structuredCandidates,
        visualQuery: '',
        visualTokens: [] as string[],
      };
    }
    const metaTokens: string[] = [];
    const visTokens: string[] = [];
    for (const tok of tokens) {
      if (isKnownVisualHint(tok)) {
        visTokens.push(tok);
        continue;
      }
      // Never let a 1-character word (e.g. single-kanji visual nouns)
      // be hijacked into metadata filtering just because it appears inside a prefecture/city name!
      const isSingleChar = Array.from(tok).length < 2;
      let matchedMeta = false;
      if (!isSingleChar) {
        for (let i = 0; i < structuredCandidates.length; i++) {
          if (matchesMetadataTokens(structuredCandidates[i], [tok])) {
            matchedMeta = true;
            break;
          }
        }
      }
      if (matchedMeta) {
        metaTokens.push(tok);
      } else {
        visTokens.push(tok);
      }
    }
    const narrowed =
      metaTokens.length > 0
        ? structuredCandidates.filter((p) => matchesMetadataTokens(p, metaTokens))
        : structuredCandidates;
    return {
      metaNarrowedCandidates: narrowed,
      visualQuery: visTokens.join(' ').trim(),
      visualTokens: visTokens,
    };
  }, [structuredCandidates, parsedQuery.textTokens, geoVersion, similarToPhotoKey]);

  const candidateSignature = useMemo(() => {
    let h = 5381;
    for (let i = 0; i < metaNarrowedCandidates.length; i++) {
      const id = metaNarrowedCandidates[i].filePath || metaNarrowedCandidates[i].id;
      for (let k = 0; k < id.length; k++) h = ((h << 5) + h + id.charCodeAt(k)) | 0;
    }
    return `${metaNarrowedCandidates.length}:${h}`;
  }, [metaNarrowedCandidates]);
  const candidatesRef = useRef(metaNarrowedCandidates);
  candidatesRef.current = metaNarrowedCandidates;
  const visualTokensRef = useRef(visualTokens);
  visualTokensRef.current = visualTokens;

  const hasEmbeddings = aiState.indexedCount > 0;

  useEffect(() => {
    const sem = visualQuery;
    if (!sem || similarToPhotoKey || !hasEmbeddings) {
      setAiResult((prev) =>
        prev.query || prev.scores.size > 0 ? { query: '', scores: EMPTY_SCORES } : prev
      );
      return;
    }
    let cancelled = false;
    void runAiSemanticSearch(visualTokensRef.current, candidatesRef.current).then((scores) => {
      if (!cancelled) {
        setAiResult({ query: sem, scores });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [visualQuery, similarToPhotoKey, hasEmbeddings, candidateSignature, retryNonce]);

  const activeAiScores = similarToPhotoKey
    ? similarScores
    : aiResult.query === visualQuery
      ? aiResult.scores
      : EMPTY_SCORES;

  const isSearching = Boolean(
    !similarToPhotoKey &&
      visualQuery &&
      (aiState.hydrating ||
        (aiState.indexedCount > 0 &&
          (aiResult.query !== visualQuery ||
            aiState.searching ||
            aiState.loadingModel)))
  );

  const baseFilteredBeforeExt = useMemo(() => {
    void geoVersion;
    if (similarToPhotoKey) {
      return structuredCandidates.filter((p) => similarScores.has(p.filePath || p.id));
    }
    return filterTextAndAiCandidates(metaNarrowedCandidates, parsedQuery, activeAiScores, visualTokens);
  }, [
    structuredCandidates,
    metaNarrowedCandidates,
    parsedQuery,
    activeAiScores,
    similarScores,
    similarToPhotoKey,
    visualTokens,
    geoVersion,
  ]);

  const extCounts = useMemo(
    () => computeExtCounts(baseFilteredBeforeExt, selectedExts),
    [baseFilteredBeforeExt, selectedExts]
  );

  const filteredPhotos = useMemo(() => {
    if (similarToPhotoKey) {
      // In "Find Similar Photos" mode, always rank by highest visual similarity first!
      return sortAndFilterByExt(
        baseFilteredBeforeExt,
        selectedExts,
        'relevance',
        'desc',
        similarScores,
        '__similar__'
      );
    }
    return sortAndFilterByExt(
      baseFilteredBeforeExt,
      selectedExts,
      sortBy,
      sortOrder,
      activeAiScores,
      visualQuery
    );
  }, [
    baseFilteredBeforeExt,
    selectedExts,
    sortBy,
    sortOrder,
    activeAiScores,
    similarScores,
    similarToPhotoKey,
    visualQuery,
  ]);

  return {
    activePhotos,
    trashedPhotos,
    filteredPhotos,
    baseFilteredCount: baseFilteredBeforeExt.length,
    extCounts,
    geoVersion,
    isSearching,
    searchStatusText:
      aiState.loadingModel || aiState.modelProgress
        ? aiState.modelProgress || tLang('AI検索モデルを読込中...', 'Loading AI search model...')
        : '',
    searchError: aiState.error,
    parsedChips: parsedQuery.chips,
    parsedQuery,
    retryAiSearch,
  };
}
