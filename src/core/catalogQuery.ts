import type { PhotoItem } from '../types/photo';
import {
  matchesMetadataTokens,
  matchesStructuredFilter,
  type ParsedNaturalQuery,
} from './naturalSearch';
import { hasNonDefaultEdits, type CatalogSortBy, type CatalogSortOrder } from './storage';

export type CatalogThumbSize = 'xs' | 'sm' | 'md' | 'lg' | 'xl';

export const CATALOG_THUMB_SIZES: CatalogThumbSize[] = ['xs', 'sm', 'md', 'lg', 'xl'];

export type CatalogFilter =
  | { type: 'all' }
  | { type: 'recent' }
  | { type: 'edited' }
  | { type: 'map' }
  | { type: 'trash' }
  | { type: 'folder'; name: string }
  | { type: 'album'; id: string; name: string };

export const RAW_EXT_SET = new Set([
  '.raf',
  '.arw',
  '.cr2',
  '.cr3',
  '.nef',
  '.nrw',
  '.orf',
  '.rw2',
  '.dng',
  '.pef',
  '.srw',
]);

export function isRawFilePath(nameOrPath: string): boolean {
  const dot = nameOrPath.lastIndexOf('.');
  if (dot < 0 || dot >= nameOrPath.length - 1) return false;
  return RAW_EXT_SET.has(nameOrPath.slice(dot).toLowerCase());
}

export function getPhotoExtGroup(name: string): string {
  const dot = name.lastIndexOf('.');
  if (dot < 0 || dot >= name.length - 1) return 'OTHER';
  const ext = name.slice(dot + 1).toUpperCase();
  if (ext === 'JPG' || ext === 'JPEG') return 'JPG';
  return ext;
}

export function filterStructuredCandidates(
  activePhotos: PhotoItem[],
  trashedPhotos: PhotoItem[],
  activeFilter: CatalogFilter,
  parsedQuery: ParsedNaturalQuery
): PhotoItem[] {
  let base: PhotoItem[];
  if (activeFilter.type === 'trash') {
    base = trashedPhotos;
  } else if (activeFilter.type === 'edited') {
    base = activePhotos.filter((p) => hasNonDefaultEdits(p.edits));
  } else if (activeFilter.type === 'recent') {
    if (activePhotos.length === 0) {
      base = [];
    } else {
      let newestTs = 0;
      for (let i = 0; i < activePhotos.length; i++) {
        if (activePhotos[i].addedAt > newestTs) newestTs = activePhotos[i].addedAt;
      }
      const cutoff = newestTs - 30 * 86_400_000;
      base = activePhotos.filter((p) => p.addedAt >= cutoff);
    }
  } else if (activeFilter.type === 'folder') {
    base = activePhotos.filter((p) => {
      const fn =
        (p.folderName || 'RAW').replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') || 'RAW';
      return fn === activeFilter.name || fn.startsWith(`${activeFilter.name}/`);
    });
  } else if (activeFilter.type === 'album') {
    base = activePhotos.filter((p) => p.albumIds?.includes(activeFilter.id));
  } else {
    base = activePhotos;
  }

  if (parsedQuery.raw) {
    base = base.filter((p) => matchesStructuredFilter(p, parsedQuery));
  }
  return base;
}

export function filterTextAndAiCandidates(
  structuredCandidates: PhotoItem[],
  parsedQuery: ParsedNaturalQuery,
  aiScores: ReadonlyMap<string, number>,
  visualTokensOverride?: string[]
): PhotoItem[] {
  const tokens = visualTokensOverride ?? parsedQuery.textTokens;
  if (tokens.length === 0) return structuredCandidates;
  // When visualTokensOverride is provided, metadata tokens were already filtered in useCatalogQuery.
  // Never substring-match visual words (e.g. single kanji animals inside city names) against metadata!
  if (visualTokensOverride !== undefined) {
    return structuredCandidates.filter((p) => aiScores.has(p.filePath || p.id));
  }
  return structuredCandidates.filter((p) => {
    if (matchesMetadataTokens(p, tokens)) return true;
    const key = p.filePath || p.id;
    return aiScores.has(key);
  });
}

export function computeExtCounts(
  photos: PhotoItem[],
  selectedExts?: ReadonlySet<string>
): Array<[string, number]> {
  const map = new Map<string, number>();
  for (const p of photos) {
    const g = getPhotoExtGroup(p.name);
    map.set(g, (map.get(g) ?? 0) + 1);
  }
  if (selectedExts) {
    for (const ext of selectedExts) {
      if (!map.has(ext)) {
        map.set(ext, 0);
      }
    }
  }
  const order = [
    'RAF', 'ARW', 'CR3', 'CR2', 'NEF', 'NRW', 'ORF', 'RW2', 'DNG', 'PEF', 'SRW',
    'JPG', 'PNG', 'WEBP',
  ];
  return Array.from(map.entries()).sort((a, b) => {
    const ia = order.indexOf(a[0]);
    const ib = order.indexOf(b[0]);
    if (ia !== -1 && ib !== -1) return ia - ib;
    if (ia !== -1) return -1;
    if (ib !== -1) return 1;
    return a[0].localeCompare(b[0]);
  });
}

export function sortAndFilterByExt(
  baseBeforeExt: PhotoItem[],
  selectedExts: ReadonlySet<string>,
  sortBy: CatalogSortBy,
  sortOrder: CatalogSortOrder,
  aiScores: ReadonlyMap<string, number>,
  semanticQuery: string
): PhotoItem[] {
  const base =
    selectedExts.size > 0
      ? baseBeforeExt.filter((p) => selectedExts.has(getPhotoExtGroup(p.name)))
      : baseBeforeExt;

  const dir = sortOrder === 'asc' ? 1 : -1;
  const sorted = [...base];
  if (sortBy === 'relevance' && aiScores.size > 0 && semanticQuery) {
    sorted.sort((a, b) => {
      const sa = aiScores.get(a.filePath || a.id) ?? 0;
      const sb = aiScores.get(b.filePath || b.id) ?? 0;
      if (sa !== sb) return (sa - sb) * dir;
      return b.addedAt - a.addedAt;
    });
  } else if (sortBy === 'name') {
    sorted.sort((a, b) => {
      const cmp = a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
      return cmp * dir;
    });
  } else {
    sorted.sort((a, b) => (a.addedAt - b.addedAt) * dir);
  }
  return sorted;
}
