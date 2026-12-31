// Google Photos + Pinterest style local AI search engine powered by Google SigLIP 2.
// Precision techniques:
//   1. Multi-angle English visual prompt expansion with Japanese synonym/polite-prefix normalization
//   2. Contrastive negative prompt subtraction (suppresses water bottles/signs/vases/wrong foods)
//   3. Corpus mean-centering & L2 re-normalization (eliminates CLIP/SigLIP Cone-Effect hubness)
//   4. True multi-token visual intersection (e.g. "night shrine", "sea sunset", "ramen gyoza")
//   5. Instant Image-to-Image "Find Similar Photos" on centered embeddings (< 5ms!)

import type { PhotoItem } from '../types/photo';
import {
  DEFAULT_AI_MODEL_ID,
  loadPelagicSettings,
  type AiDevicePreference,
  type AiSearchSensitivity,
} from './storage';
import { getCachedThumb } from './thumbCache';

const INITIAL_SETTINGS = loadPelagicSettings();
let currentModelId =
  (typeof INITIAL_SETTINGS.aiModelId === 'string' && INITIAL_SETTINGS.aiModelId.trim()) ||
  DEFAULT_AI_MODEL_ID;
let currentDevicePref: AiDevicePreference =
  INITIAL_SETTINGS.aiDevice === 'webgpu' || INITIAL_SETTINGS.aiDevice === 'wasm'
    ? INITIAL_SETTINGS.aiDevice
    : 'auto';
let currentSensitivity: AiSearchSensitivity =
  INITIAL_SETTINGS.aiSearchSensitivity === 'precision' ||
  INITIAL_SETTINGS.aiSearchSensitivity === 'recall'
    ? INITIAL_SETTINGS.aiSearchSensitivity
    : 'balanced';

/**
 * Parses either a Hugging Face repo ID ("onnx-community/siglip2-...")
 * or a full URL ("https://huggingface.co/..." or custom mirror URL).
 */
function resolveModelTarget(raw: string): { repoId: string; remoteHost: string } {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return { repoId: DEFAULT_AI_MODEL_ID, remoteHost: 'https://huggingface.co/' };
  }
  const hfPrefix = /^https?:\/\/(?:www\.)?huggingface\.co\//i;
  if (hfPrefix.test(trimmed)) {
    return {
      repoId: trimmed.replace(hfPrefix, '').replace(/\/(tree|blob)\/[^/]+.*$/, ''),
      remoteHost: 'https://huggingface.co/',
    };
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const path = u.pathname.replace(/^\/+|\/+$/g, '');
      return {
        repoId: path || DEFAULT_AI_MODEL_ID,
        remoteHost: `${u.origin}/`,
      };
    } catch {
      return { repoId: trimmed, remoteHost: 'https://huggingface.co/' };
    }
  }
  return { repoId: trimmed, remoteHost: 'https://huggingface.co/' };
}

export function getAiSearchConfig(): {
  modelId: string;
  device: AiDevicePreference;
  sensitivity: AiSearchSensitivity;
} {
  return {
    modelId: currentModelId,
    device: currentDevicePref,
    sensitivity: currentSensitivity,
  };
}

export function configureAiSearch(patch: {
  modelId?: string;
  device?: AiDevicePreference;
  sensitivity?: AiSearchSensitivity;
}): void {
  const nextModel =
    patch.modelId !== undefined ? patch.modelId.trim() || DEFAULT_AI_MODEL_ID : currentModelId;
  const nextDevice = patch.device ?? currentDevicePref;
  const nextSens = patch.sensitivity ?? currentSensitivity;

  const modelChanged = nextModel !== currentModelId;
  const deviceChanged = nextDevice !== currentDevicePref;

  currentModelId = nextModel;
  currentDevicePref = nextDevice;
  currentSensitivity = nextSens;

  if (modelChanged || deviceChanged) {
    stopIndexingFlag = true;
    visionModel = null;
    imageProcessor = null;
    textModel = null;
    textTokenizer = null;
    resetTextWorker();
    promptVecCache.clear();
    setState({ ready: false, indexing: false, error: null });
  }
}

export async function clearAiEmbeddings(): Promise<void> {
  stopIndexingFlag = true;
  embeddings.clear();
  centeredEmbeddings.clear();
  cachedCenterSize = -1;
  globalBgSample = [];
  cachedBgSampleSize = -1;
  globalCenteredBgSample = [];
  cachedCenteredBgSampleSize = -1;
  promptVecCache.clear();
  setState({ indexing: false, indexedCount: 0, totalToIndex: 0, error: null });
  if (window.pelagicApi?.clearPhotoEmbeddings) {
    try {
      await window.pelagicApi.clearPhotoEmbeddings();
    } catch {
      // ignore
    }
  }
}

export async function clearAiModelCache(): Promise<number> {
  stopIndexingFlag = true;
  visionModel = null;
  imageProcessor = null;
  textModel = null;
  textTokenizer = null;
  resetTextWorker();
  promptVecCache.clear();
  setState({ ready: false, indexing: false, error: null });
  let deleted = 0;
  try {
    if (typeof caches !== 'undefined' && caches.keys) {
      const keys = await caches.keys();
      for (const k of keys) {
        if (/transformers|huggingface|onnx/i.test(k)) {
          if (await caches.delete(k)) deleted++;
        }
      }
    }
  } catch {
    // ignore
  }
  return deleted;
}

interface VisualQuerySpec {
  positives: string[];
  negatives?: string[];
}

const FOOD_NON_DESSERT_NEG = [
  'a sweet cake, ice cream, parfait, or dessert pastry',
  'a street sign, notice board, or empty room',
];

const DRINK_ALCOHOL_NEG = [
  'a clear plastic PET bottle of plain mineral water or bottled tea',
  'a cup of hot green tea, coffee, or soft drink',
  'a street sign, notice board, or information placard',
  'a red vase, ceramic jar, or shrine statue',
];

const DESSERT_NEG = [
  'savory Japanese curry rice, omelet rice, ramen noodles, or fried gyoza dumplings',
  'grilled meat steak, hamburger, or savory dinner plate',
];

// Curated visual specs for common Japanese photography terms.
// Any word NOT listed still works seamlessly via SigLIP 2's native multilingual encoder!
const JA_VISUAL_SPECS: Record<string, VisualQuerySpec> = {
  // Noodles & Japanese mains
  ラーメン: {
    positives: [
      'a close-up photo of Japanese ramen noodles in broth with chashu pork in a bowl',
      'a steaming bowl of Japanese ramen soup with noodles, menma, and green onions',
    ],
    negatives: ['Japanese curry rice, sushi plate, cake dessert, or plain salad'],
  },
  つけ麺: {
    positives: ['a photo of Japanese tsukemen dipping ramen noodles next to thick dipping broth'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  うどん: {
    positives: ['a photo of thick white Japanese udon noodles in clear dashi broth bowl'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  そば: {
    positives: ['a photo of Japanese soba buckwheat noodles on a bamboo zaru tray or in soup'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  パスタ: {
    positives: ['a photo of spaghetti or Italian pasta dish with sauce on a plate'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  寿司: {
    positives: [
      'a close-up photo of Japanese nigiri sushi pieces with raw fish on rice',
      'an assorted sushi platter with nigiri and sushi rolls on a plate',
    ],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  刺身: {
    positives: ['a photo of fresh Japanese sashimi raw fish slices garnished with wasabi on a plate'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  海鮮丼: {
    positives: ['a photo of Japanese kaisendon seafood rice bowl topped with sliced raw fish'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  カレー: {
    positives: [
      'a photo of Japanese curry and white rice served together on a plate',
      'a bowl of Indian curry with naan bread or rice',
    ],
    negatives: ['a slice of sweet cake, ramen soup bowl, or raw sushi'],
  },
  カツカレー: {
    positives: ['a photo of Japanese katsu curry with crispy fried pork cutlet over curry and rice'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  とんかつ: {
    positives: ['a photo of Japanese tonkatsu breaded fried pork cutlet sliced with shredded cabbage'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  味噌カツ: {
    positives: ['a photo of Nagoya miso katsu fried pork cutlet covered in dark brown red miso sauce'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  天ぷら: {
    positives: ['a photo of Japanese tempura deep-fried battered shrimp and vegetables'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  唐揚げ: {
    positives: ['a photo of Japanese karaage crispy fried chicken pieces on a plate'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  餃子: {
    positives: ['a close-up photo of pan-fried Japanese gyoza dumplings lined up on a plate'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  炒飯: {
    positives: ['a photo of fried rice chahan in a bowl or plate'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  オムライス: {
    positives: ['a photo of Japanese omurice yellow egg omelette over fried rice topped with ketchup or demi-glace'],
    negatives: DESSERT_NEG.slice(1),
  },
  ハンバーグ: {
    positives: ['a photo of Japanese hamburg steak meat patty with brown sauce on a hot skillet or plate'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  ステーキ: {
    positives: ['a photo of grilled sliced beef steak on a hot iron plate or dining dish'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  焼肉: {
    positives: ['a photo of Japanese yakiniku grilled beef slices cooking over a tabletop charcoal grill'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  焼き鳥: {
    positives: ['a photo of Japanese yakitori grilled chicken skewers on a plate'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  お好み焼き: {
    positives: ['a photo of Japanese okonomiyaki savory pancake with brown sauce and mayonnaise'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  たこ焼き: {
    positives: ['a photo of Japanese takoyaki round octopus balls topped with bonito flakes and sauce'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  ハンバーガー: {
    positives: ['a photo of a hamburger sandwich with sesame bun, beef patty, and lettuce'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  ピザ: {
    positives: ['a photo of baked pizza with melted cheese and toppings'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  サンドイッチ: {
    positives: ['a photo of sliced bread sandwiches with fillings on a plate'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  パン: {
    positives: ['a photo of freshly baked bread, thick toast, croissant, or bakery pastry'],
  },
  サラダ: {
    positives: ['a photo of fresh green vegetable salad in a bowl or plate'],
  },
  鍋: {
    positives: ['a photo of Japanese nabe hot pot stew simmering in a pot on a table'],
  },
  定食: {
    positives: ['a photo of a Japanese teishoku set meal tray with rice, miso soup, and main dish'],
  },
  弁当: {
    positives: ['a photo of a Japanese bento lunch box with rice and side dishes'],
  },
  料理: {
    positives: [
      'a photo of a delicious meal or plated restaurant dish on a dining table',
      'Japanese food served in bowls and plates on a table',
    ],
  },

  // Desserts & Drinks
  ケーキ: {
    positives: [
      'a close-up photo of a slice of strawberry shortcake, cheesecake, or chocolate cake on a dessert plate',
      'a sweet cream cake or pastry dessert at a cafe',
    ],
    negatives: DESSERT_NEG,
  },
  スイーツ: {
    positives: [
      'a photo of sweet cake, parfait, pudding, or dessert pastry on a plate',
      'Japanese sweets, ice cream, or cream dessert at a cafe',
    ],
    negatives: DESSERT_NEG,
  },
  パフェ: {
    positives: ['a photo of a tall glass dessert parfait layered with ice cream, whipped cream, and fruit'],
    negatives: DESSERT_NEG,
  },
  プリン: {
    positives: ['a photo of custard pudding with dark caramel sauce on a dessert dish'],
    negatives: DESSERT_NEG,
  },
  アイス: {
    positives: ['a photo of ice cream scoop, soft serve cone, or gelato dessert'],
    negatives: ['medicine pills, capsules, or savory hot food'],
  },
  かき氷: {
    positives: ['a photo of Japanese kakigori shaved ice mountain dessert topped with colorful syrup'],
    negatives: DESSERT_NEG,
  },
  和菓子: {
    positives: ['a photo of traditional Japanese wagashi sweets like mochi, dango, or anmitsu with matcha'],
    negatives: DESSERT_NEG,
  },
  コーヒー: {
    positives: [
      'a photo of a cup of hot coffee, espresso, or latte art in a ceramic mug',
      'an iced coffee or cafe latte glass on a cafe table',
    ],
    negatives: ['medicine pills, beer mug, or plastic water bottle'],
  },
  カフェ: {
    positives: ['a photo of a coffee cup and cake or pastry on a cozy cafe table'],
  },
  茶: {
    positives: ['a photo of a cup of Japanese green tea or matcha tea in a teacup'],
  },
  ビール: {
    positives: [
      'a close-up photo of a cold glass mug of golden draft beer with thick white foam on a table',
      'a pint glass or bottle of beer at a restaurant or izakaya',
    ],
    negatives: DRINK_ALCOHOL_NEG,
  },
  酒: {
    positives: [
      'a cold glass mug of draft beer with white foam on a dining table',
      'Japanese sake bottle and ochoko cup or shochu drink at an izakaya',
      'glass bottles of liquor, whiskey, wine, or Japanese sake lined up',
      'a glass mug of golden highball, sour, or cocktail alcoholic drink with ice',
    ],
    negatives: DRINK_ALCOHOL_NEG,
  },
  日本酒: {
    positives: ['a Japanese sake glass bottle and small ochoko sake cup on a table'],
    negatives: DRINK_ALCOHOL_NEG,
  },
  ハイボール: {
    positives: ['a glass mug of golden highball whiskey soda with ice and lemon on a table'],
    negatives: DRINK_ALCOHOL_NEG,
  },
  ワイン: {
    positives: ['a stemmed wine glass filled with red or white wine next to a wine bottle'],
    negatives: DRINK_ALCOHOL_NEG,
  },
  果物: {
    positives: ['a photo of fresh fruit such as berries, strawberries, apples, or oranges'],
  },
  ブルーベリー: {
    positives: ['a close-up photo of dark blue blueberries in a bowl or container'],
  },

  // Everyday items & tech
  薬: {
    positives: [
      'a close-up photo of medicine pills, capsules, or supplement tablets',
      'pharmaceutical tablets, blister pack, or vitamin supplement bottle',
    ],
    negatives: ['food dish, cake, or ice cream'],
  },
  カメラ: {
    positives: ['a photo of a digital camera, mirrorless camera body, or camera lens'],
  },
  キーボード: {
    positives: ['a photo of a mechanical or computer keyboard on a desk'],
  },
  パソコン: {
    positives: ['a photo of a laptop computer or desktop monitor workstation on a desk'],
  },
  本: {
    positives: ['a photo of printed books, manga, or magazines'],
  },
  服: {
    positives: ['a photo of clothing, jacket, shirt, or fashion outfit'],
  },
  靴: {
    positives: ['a photo of shoes, sneakers, or boots'],
  },

  // Animals & Nature
  鳥: {
    positives: [
      'a close-up photo of a wild bird or pigeon with feathers and beak',
      'a bird perched on a tree branch, wire, or ground outdoors',
      'a bird flying in the sky or standing near water',
    ],
    negatives: ['fish in an aquarium tank, turtle, frog, lizard, or cat'],
  },
  猫: {
    positives: [
      'a close-up photo of a cute cat or kitten face',
      'a cat sitting, sleeping, or walking indoors or outdoors',
    ],
    negatives: ['a dog, food plate, or building'],
  },
  犬: {
    positives: [
      'a close-up photo of a dog or puppy face',
      'a dog walking or sitting outdoors or indoors',
    ],
    negatives: ['a cat, food plate, or street sign'],
  },
  花: {
    positives: [
      'a close-up macro photo of colorful blooming flowers and petals',
      'a garden or park flowerbed full of blooming flowers outdoors',
    ],
  },
  桜: {
    positives: [
      'a close-up photo of pink cherry blossom sakura flowers on a branch',
      'rows of blooming pink sakura cherry blossom trees in a park or along a river',
    ],
  },
  紅葉: {
    positives: [
      'a close-up photo of red and orange Japanese maple autumn leaves',
      'scenic autumn foliage trees with red and yellow leaves at a park or temple',
    ],
  },
  海: {
    positives: [
      'a scenic photo of blue ocean sea water, waves, and horizon',
      'a sandy beach, coastal shoreline, or harbor view by the sea',
    ],
  },
  空: {
    positives: ['a photo of expansive blue sky and white clouds'],
  },
  夕焼け: {
    positives: ['a photo of glowing orange and purple sunset twilight sky'],
  },
  夜景: {
    positives: [
      'a photo of city night view with glowing skyscraper lights and illuminated streets',
      'nighttime urban street scene with neon signs and glowing lights',
    ],
  },
  夜: {
    positives: ['a nighttime outdoor photo under dark night sky with artificial lights'],
  },
  星空: {
    positives: ['a night photo of starry sky filled with stars and Milky Way'],
  },
  山: {
    positives: [
      'a scenic landscape photo of mountains, peaks, and ridgelines',
      'a mountain hiking trail or distant mountain range under the sky',
    ],
  },
  川: {
    positives: [
      'a scenic photo of a flowing river, stream, or riverside view',
      'a river running through nature or a Japanese town',
    ],
  },
  湖: {
    positives: ['a scenic photo of a calm lake or pond reflecting the sky and trees'],
  },
  滝: {
    positives: ['a photo of a waterfall cascading down rocks in nature'],
  },
  森: {
    positives: ['a photo of a lush green forest, woods, or tall trees'],
  },
  木: {
    positives: ['a photo of trees, foliage, or a large tree outdoors'],
  },
  雪: {
    positives: ['a winter landscape photo covered in white snow'],
  },
  雨: {
    positives: ['a photo of a rainy street with wet reflections or umbrellas'],
  },
  イルミネーション: {
    positives: ['a night photo of colorful decorative light illuminations and glowing LED trees'],
  },
  魚: {
    positives: [
      'a photo of live fish swimming in water or an aquarium tank',
      'a close-up photo of colorful tropical fish or Japanese koi carp',
    ],
    negatives: ['a bird with feathers, a cat, or a dog'],
  },
  肉: {
    positives: [
      'a close-up photo of cooked grilled meat, steak, or yakiniku on a plate',
      'a savory meat dish with beef or pork',
    ],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  丼: {
    positives: ['a photo of a Japanese donburi rice bowl topped with meat, egg, tempura, or seafood'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  焼きそば: {
    positives: ['a photo of Japanese yakisoba stir-fried noodles with sauce on a plate'],
    negatives: FOOD_NON_DESSERT_NEG,
  },
  おにぎり: {
    positives: ['a photo of Japanese onigiri triangular rice ball wrapped in nori seaweed'],
    negatives: FOOD_NON_DESSERT_NEG,
  },

  // Travel, architecture & transport
  神社: {
    positives: [
      'a photo of a Japanese Shinto shrine with a red torii gate',
      'a traditional wooden Japanese Shinto shrine building and courtyard',
    ],
  },
  寺: {
    positives: [
      'a photo of a historic Japanese Buddhist temple building and tiled roof',
      'a Japanese temple pagoda, stone lanterns, and temple grounds',
    ],
  },
  城: {
    positives: ['a photo of a traditional Japanese castle keep with stone walls'],
  },
  橋: {
    positives: ['a photo of a bridge spanning over a river, bay, or valley'],
  },
  タワー: {
    positives: ['a photo of a tall observation tower or landmark tower against the sky'],
  },
  駅: {
    positives: ['a photo of a Japanese railway station platform, tracks, or station building'],
  },
  港: {
    positives: ['a photo of a harbor, port, pier, and boats on the water'],
  },
  船: {
    positives: ['a photo of a ship, ferry, or boat sailing on the sea or river'],
  },
  電車: {
    positives: [
      'a photo of a commuter train or subway car on railway tracks',
      'a train stopped at a Japanese railway station platform',
    ],
  },
  新幹線: {
    positives: ['a photo of a Japanese Shinkansen bullet train at a station or on tracks'],
  },
  車: {
    positives: ['a photo of an automobile car parked or driving on a road'],
  },
  飛行機: {
    positives: ['a photo of a passenger airplane at an airport or flying in the sky'],
  },
  花火: {
    positives: ['a photo of bright colorful fireworks exploding in the night sky'],
  },
  水族館: {
    positives: ['a photo of glowing blue aquarium fish tank with swimming fish or jellyfish'],
  },
  動物園: {
    positives: ['a photo of wild animals at a zoo enclosure'],
  },
  公園: {
    positives: ['a photo of a green public park with trees, lawn, and walking paths'],
  },
  街並み: {
    positives: ['a photo of a Japanese city street, shopping arcade, or urban buildings'],
  },
  建物: {
    positives: ['a photo of architecture, modern building exterior, or historic facade'],
  },
  人物: {
    positives: ['a portrait photo of a person or people'],
  },
  自撮り: {
    positives: ['a selfie portrait photo of a person facing the camera'],
  },
};

// Japanese alias -> canonical key in JA_VISUAL_SPECS
const JA_ALIASES: Record<string, string> = {
  らーめん: 'ラーメン',
  拉麺: 'ラーメン',
  中華そば: 'ラーメン',
  すし: '寿司',
  さしみ: '刺身',
  かれー: 'カレー',
  カレーライス: 'カレー',
  トンカツ: 'とんかつ',
  豚カツ: 'とんかつ',
  からあげ: '唐揚げ',
  から揚げ: '唐揚げ',
  ぎょうざ: '餃子',
  ギョーザ: '餃子',
  チャーハン: '炒飯',
  やきにく: '焼肉',
  焼き肉: '焼肉',
  やきとり: '焼き鳥',
  スパゲッティ: 'パスタ',
  トースト: 'パン',
  ごはん: '料理',
  ご飯: '料理',
  食事: '料理',
  ランチ: '料理',
  ディナー: '料理',
  ショートケーキ: 'ケーキ',
  チーズケーキ: 'ケーキ',
  チョコケーキ: 'ケーキ',
  デザート: 'スイーツ',
  甘いもの: 'スイーツ',
  アイスクリーム: 'アイス',
  ソフトクリーム: 'アイス',
  珈琲: 'コーヒー',
  喫茶店: 'カフェ',
  抹茶: '茶',
  緑茶: '茶',
  アルコール: '酒',
  焼酎: '酒',
  居酒屋: '酒',
  フルーツ: '果物',
  サプリ: '薬',
  サプリメント: '薬',
  錠剤: '薬',
  カプセル: '薬',
  ねこ: '猫',
  ネコ: '猫',
  いぬ: '犬',
  イヌ: '犬',
  柴犬: '犬',
  さくら: '桜',
  ビーチ: '海',
  砂浜: '海',
  青空: '空',
  夕日: '夕焼け',
  朝日: '夕焼け',
  雪景色: '雪',
  池: '湖',
  林: '森',
  樹木: '木',
  フェリー: '船',
  ボート: '船',
  牛丼: '丼',
  カツ丼: '丼',
  天丼: '丼',
  親子丼: '丼',
  おむすび: 'おにぎり',
  列車: '電車',
  鉄道: '電車',
  自動車: '車',
  人: '人物',
};

function resolveCanonicalKey(token: string): string | null {
  const clean = token.normalize('NFKC').trim();
  if (!clean) return null;
  if (JA_VISUAL_SPECS[clean]) return clean;
  if (JA_ALIASES[clean]) return JA_ALIASES[clean];
  // Strip polite Japanese honorific prefix "o-" from common food/object nouns
  if (clean.length >= 2 && clean.startsWith('お')) {
    const stripped = clean.slice(1);
    if (JA_VISUAL_SPECS[stripped]) return stripped;
    if (JA_ALIASES[stripped]) return JA_ALIASES[stripped];
  }
  return null;
}

export interface AiSearchState {
  ready: boolean;
  loadingModel: boolean;
  modelProgress: string;
  indexing: boolean;
  indexedCount: number;
  totalToIndex: number;
  searching: boolean;
  hydrating: boolean;
  error: string | null;
}

const embeddings = new Map<string, Int8Array>();
const listeners = new Set<() => void>();

// Cached corpus mean-centered int8 embeddings (4x smaller than Float32, invalidated when embeddings change)
let cachedCenterSize = -1;
let centeredEmbeddings = new Map<string, Int8Array>();

let state: AiSearchState = {
  ready: false,
  loadingModel: false,
  modelProgress: '',
  indexing: false,
  indexedCount: 0,
  totalToIndex: 0,
  searching: false,
  hydrating: true,
  error: null,
};

let dbLoaded = false;
let hydratePromise: Promise<void> | null = null;
let stopIndexingFlag = false;

// Lazy-loaded Transformers.js instances
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let visionModel: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let imageProcessor: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let textModel: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let textTokenizer: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let rawImageCtor: any = null;

// Single-flight model loaders & strict mutex for ONNX Runtime text inference
let visionModelPromise: Promise<void> | null = null;
let textModelPromise: Promise<void> | null = null;
let textInferenceQueue: Promise<unknown> = Promise.resolve();
let activeSearchCount = 0;

function setState(patch: Partial<AiSearchState>): void {
  state = { ...state, ...patch };
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore
    }
  }
}

export function getAiSearchState(): AiSearchState {
  return state;
}

export function subscribeAiSearch(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function hasPhotoAiEmbedding(photoKey: string): boolean {
  return Boolean(photoKey && embeddings.has(photoKey));
}

export function isKnownVisualHint(token: string): boolean {
  return resolveCanonicalKey(token) !== null;
}

function normalizeAndQuantize(vec: Float32Array): Int8Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const invNorm = sumSq > 1e-12 ? 1 / Math.sqrt(sumSq) : 1;
  const out = new Int8Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    const v = Math.round(vec[i] * invNorm * 127);
    out[i] = v > 127 ? 127 : v < -127 ? -127 : v;
  }
  return out;
}

function normalizeFloat(vec: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const invNorm = sumSq > 1e-12 ? 1 / Math.sqrt(sumSq) : 1;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] * invNorm;
  return out;
}

function int8ToBase64(arr: Int8Array): string {
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin);
}

function base64ToInt8(b64: string): Int8Array | null {
  try {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Int8Array(bytes.buffer);
  } catch {
    return null;
  }
}

function dotInt8Float(emb: Int8Array, vec: Float32Array): number {
  let d0 = 0;
  let d1 = 0;
  let d2 = 0;
  let d3 = 0;
  const len = Math.min(emb.length, vec.length);
  const len4 = len & ~3;
  let i = 0;
  for (; i < len4; i += 4) {
    d0 += emb[i] * vec[i];
    d1 += emb[i + 1] * vec[i + 1];
    d2 += emb[i + 2] * vec[i + 2];
    d3 += emb[i + 3] * vec[i + 3];
  }
  let dot = d0 + d1 + d2 + d3;
  for (; i < len; i++) dot += emb[i] * vec[i];
  return dot / 127;
}

function dotInt8Int8(a: Int8Array, b: Int8Array): number {
  let d0 = 0;
  let d1 = 0;
  let d2 = 0;
  let d3 = 0;
  const len = Math.min(a.length, b.length);
  const len4 = len & ~3;
  let i = 0;
  for (; i < len4; i += 4) {
    d0 += a[i] * b[i];
    d1 += a[i + 1] * b[i + 1];
    d2 += a[i + 2] * b[i + 2];
    d3 += a[i + 3] * b[i + 3];
  }
  let dot = d0 + d1 + d2 + d3;
  for (; i < len; i++) dot += a[i] * b[i];
  return dot / (127 * 127);
}

/**
 * Builds corpus mean-centered, L2-normalized int8 image vectors for Image-to-Image similarity.
 * Removing 65% of the corpus mean suppresses generic lighting/camera-tone bias so
 * "Find Similar Photos" focuses sharply on shared subject matter and composition!
 */
function ensureCenteredEmbeddings(): Map<string, Int8Array> {
  if (cachedCenterSize === embeddings.size && centeredEmbeddings.size === embeddings.size) {
    return centeredEmbeddings;
  }
  centeredEmbeddings = new Map();
  const n = embeddings.size;
  if (n === 0) {
    cachedCenterSize = 0;
    return centeredEmbeddings;
  }
  const firstEmb = embeddings.values().next().value as Int8Array;
  const dim = firstEmb.length;
  const mean = new Float32Array(dim);
  for (const emb of embeddings.values()) {
    if (emb.length !== dim) continue;
    for (let d = 0; d < dim; d++) mean[d] += emb[d] / 127;
  }
  const invN = 0.65 / n;
  for (let d = 0; d < dim; d++) mean[d] *= invN;

  const tmp = new Float32Array(dim);
  for (const [key, emb] of embeddings.entries()) {
    if (emb.length !== dim) continue;
    let sumSq = 0;
    for (let d = 0; d < dim; d++) {
      const val = emb[d] / 127 - mean[d];
      tmp[d] = val;
      sumSq += val * val;
    }
    const invNorm = sumSq > 1e-12 ? 127 / Math.sqrt(sumSq) : 127;
    const out = new Int8Array(dim);
    for (let d = 0; d < dim; d++) {
      const q = Math.round(tmp[d] * invNorm);
      out[d] = q > 127 ? 127 : q < -127 ? -127 : q;
    }
    centeredEmbeddings.set(key, out);
  }
  cachedCenterSize = n;
  return centeredEmbeddings;
}

// Cached global background sample (up to 2048 strided embeddings) so Z-score & refPeak
// stay accurately calibrated even when searching inside a small folder, date, or city!
let cachedBgSampleSize = -1;
let globalBgSample: Int8Array[] = [];
let cachedCenteredBgSampleSize = -1;
let globalCenteredBgSample: Int8Array[] = [];

function getGlobalBgSample(): Int8Array[] {
  if (cachedBgSampleSize === embeddings.size) return globalBgSample;
  const total = embeddings.size;
  if (total === 0) {
    globalBgSample = [];
    cachedBgSampleSize = 0;
    return globalBgSample;
  }
  const maxSample = 2048;
  const stride = total > maxSample ? total / maxSample : 1;
  const out: Int8Array[] = [];
  let idx = 0;
  let nextPick = 0;
  for (const emb of embeddings.values()) {
    if (idx >= nextPick) {
      out.push(emb);
      nextPick += stride;
    }
    idx++;
  }
  globalBgSample = out;
  cachedBgSampleSize = total;
  return globalBgSample;
}

function getGlobalCenteredBgSample(centered: Map<string, Int8Array>): Int8Array[] {
  if (cachedCenteredBgSampleSize === centered.size) return globalCenteredBgSample;
  const total = centered.size;
  if (total === 0) {
    globalCenteredBgSample = [];
    cachedCenteredBgSampleSize = 0;
    return globalCenteredBgSample;
  }
  const maxSample = 2048;
  const stride = total > maxSample ? total / maxSample : 1;
  const out: Int8Array[] = [];
  let idx = 0;
  let nextPick = 0;
  for (const emb of centered.values()) {
    if (idx >= nextPick) {
      out.push(emb);
      nextPick += stride;
    }
    idx++;
  }
  globalCenteredBgSample = out;
  cachedCenteredBgSampleSize = total;
  return globalCenteredBgSample;
}

export async function hydrateEmbeddingsFromDb(): Promise<void> {
  if (dbLoaded && !hydratePromise) return;
  if (hydratePromise) return hydratePromise;
  dbLoaded = true;
  hydratePromise = (async () => {
    let ok = false;
    try {
      let rows: Array<{ path: string; vec: string }> | null = null;
      if (window.pelagicApi?.supportsBinaryMedia) {
        const res = await fetch('https://pelagic.app/embeddings', { cache: 'no-store' });
        if (res.ok) {
          rows = (await res.json()) as Array<{ path: string; vec: string }>;
        }
      }
      if (!rows && window.pelagicApi?.loadPhotoEmbeddings) {
        rows = await window.pelagicApi.loadPhotoEmbeddings();
      }
      if (Array.isArray(rows)) {
        ok = true;
        // Detect dominant embedding dimension so switching models works cleanly while rejecting corrupt rows
        let activeDim = 0;
        for (let i = 0; i < Math.min(rows.length, 32); i++) {
          const probe = rows[i]?.vec ? base64ToInt8(rows[i].vec) : null;
          if (probe && probe.length >= 64) {
            activeDim = probe.length;
            break;
          }
        }
        // Decode in time-sliced chunks (<= 8ms per slice) so 17k+ embeddings NEVER freeze the UI on startup!
        let sliceStart = performance.now();
        for (let i = 0; i < rows.length; i++) {
          const r = rows[i];
          if (r?.path && r?.vec) {
            const arr = base64ToInt8(r.vec);
            if (arr && arr.length >= 64 && (activeDim === 0 || arr.length === activeDim)) {
              if (activeDim === 0) activeDim = arr.length;
              embeddings.set(r.path, arr);
            }
          }
          if ((i & 127) === 127 && performance.now() - sliceStart >= 8) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
            sliceStart = performance.now();
          }
        }
        setState({ indexedCount: embeddings.size });
      }
    } catch (err) {
      console.error('Failed to hydrate AI embeddings:', err);
    } finally {
      if (!ok) dbLoaded = false;
      hydratePromise = null;
      setState({ hydrating: false });
    }
  })();
  return hydratePromise;
}

async function detectWebGpu(): Promise<{ webgpu: boolean; shaderF16: boolean }> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const navGpu = (navigator as any).gpu;
    if (!navGpu) return { webgpu: false, shaderF16: false };
    const adapter = await navGpu.requestAdapter();
    if (!adapter) return { webgpu: false, shaderF16: false };
    return {
      webgpu: true,
      shaderF16: Boolean(adapter.features?.has?.('shader-f16')),
    };
  } catch {
    return { webgpu: false, shaderF16: false };
  }
}

async function ensureVisionModel(): Promise<void> {
  if (visionModel && imageProcessor && rawImageCtor) return;
  if (visionModelPromise) return visionModelPromise;
  visionModelPromise = (async () => {
    const { repoId, remoteHost } = resolveModelTarget(currentModelId);
    setState({ loadingModel: true, modelProgress: 'AI画像モデル読込中...', error: null });
    try {
      const gpu = currentDevicePref === 'wasm' ? { webgpu: false, shaderF16: false } : await detectWebGpu();
      const tf = await import('@huggingface/transformers');
      tf.env.allowLocalModels = false;
      tf.env.useBrowserCache = true;
      tf.env.remoteHost = remoteHost;
      rawImageCtor = tf.RawImage;
      const progress_callback = (p: { status?: string; progress?: number }) => {
        if (p.status === 'progress' && typeof p.progress === 'number') {
          setState({ modelProgress: `画像モデル読込中 ${Math.round(p.progress)}%` });
        }
      };
      const proc = await tf.AutoProcessor.from_pretrained(repoId, { progress_callback });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      let model: any = null;
      if (gpu.webgpu) {
        try {
          model = await tf.SiglipVisionModel.from_pretrained(repoId, {
            device: 'webgpu',
            dtype: gpu.shaderF16 ? 'q4f16' : 'q4',
            progress_callback,
          });
        } catch (webgpuErr) {
          if (currentDevicePref === 'webgpu') throw webgpuErr;
          console.warn('SigLIP2 Vision WebGPU failed, falling back to WASM:', webgpuErr);
        }
      }
      if (!model) {
        model = await tf.SiglipVisionModel.from_pretrained(repoId, {
          device: 'wasm',
          dtype: 'q8',
          progress_callback,
        });
      }
      imageProcessor = proc;
      visionModel = model;
      setState({ ready: true, loadingModel: false, modelProgress: '', error: null });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setState({ loadingModel: false, modelProgress: '', error: `モデル読込失敗: ${msg}` });
      throw err;
    } finally {
      visionModelPromise = null;
    }
  })();
  return visionModelPromise;
}

async function ensureTextModel(silent = false): Promise<void> {
  if (textModel && textTokenizer) return;
  if (textModelPromise) return textModelPromise;
  textModelPromise = (async () => {
    const { repoId, remoteHost } = resolveModelTarget(currentModelId);
    if (!silent) {
      setState({ loadingModel: true, modelProgress: 'AI検索モデル読込中...', error: null });
    }
    try {
      const tf = await import('@huggingface/transformers');
      tf.env.allowLocalModels = false;
      tf.env.useBrowserCache = true;
      tf.env.remoteHost = remoteHost;
      const progress_callback = (p: { status?: string; progress?: number }) => {
        if (!silent && p.status === 'progress' && typeof p.progress === 'number') {
          setState({ modelProgress: `検索モデル読込中 ${Math.round(p.progress)}%` });
        }
      };
      // Always run SiglipTextModel on WASM q8: avoids WebGPU MatMulNBits unaligned-dimension errors
      // on SO400M (1152D), uses zero VRAM, higher precision than q4, and takes <50ms per query!
      const [tok, model] = await Promise.all([
        tf.AutoTokenizer.from_pretrained(repoId, { progress_callback }),
        tf.SiglipTextModel.from_pretrained(repoId, {
          device: 'wasm',
          dtype: 'q8',
          progress_callback,
        }),
      ]);
      textTokenizer = tok;
      textModel = model;
      setState({ ready: true, loadingModel: false, modelProgress: '', error: null });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (!silent) {
        setState({ loadingModel: false, modelProgress: '', error: `検索モデル読込失敗: ${msg}` });
      }
      throw err;
    } finally {
      textModelPromise = null;
    }
  })();
  return textModelPromise;
}

function enqueueTextInference<T>(fn: () => Promise<T>): Promise<T> {
  const run = textInferenceQueue.then(fn, fn);
  textInferenceQueue = run.catch(() => undefined);
  return run;
}

// =========================================================
// Dedicated Background Web Worker for Non-Blocking Text Model Pre-Warm & Encoding
// =========================================================
type WorkerPending = {
  resolve: (val: unknown) => void;
  reject: (err: Error) => void;
};

let textWorker: Worker | null = null;
let textWorkerBroken = false;
let textWorkerReady = false;
let textWorkerPrewarmStarted = false;
let textWorkerReqId = 1;
const textWorkerPending = new Map<number, WorkerPending>();

function resetTextWorker(): void {
  textWorkerReady = false;
  textWorkerPrewarmStarted = false;
  if (textWorker) {
    try {
      textWorker.postMessage({ type: 'reset' });
    } catch {
      // ignore
    }
  }
}

function getOrCreateTextWorker(): Worker | null {
  if (textWorkerBroken || typeof Worker === 'undefined') return null;
  if (textWorker) return textWorker;
  try {
    const w = new Worker(new URL('./aiTextWorker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (ev: MessageEvent) => {
      const msg = ev.data as
        | { type: 'progress'; progress: number }
        | { type: 'ready' }
        | { type: 'prewarm_done'; id: number }
        | { type: 'encoded'; id: number; vectors: Float32Array[] }
        | { type: 'error'; id?: number; message?: string };
      if (!msg) return;
      if (msg.type === 'progress') {
        if (state.searching || state.loadingModel) {
          setState({ modelProgress: `検索モデル読込中 ${msg.progress}%` });
        }
        return;
      }
      if (msg.type === 'ready') {
        textWorkerReady = true;
        setState({ ready: true, loadingModel: false, modelProgress: '', error: null });
        return;
      }
      if (msg.type === 'prewarm_done' || msg.type === 'encoded') {
        const p = textWorkerPending.get(msg.id);
        if (p) {
          textWorkerPending.delete(msg.id);
          p.resolve(msg.type === 'encoded' ? msg.vectors : undefined);
        }
        return;
      }
      if (msg.type === 'error') {
        const err = new Error(msg.message || 'Worker error');
        if (typeof msg.id === 'number') {
          const p = textWorkerPending.get(msg.id);
          if (p) {
            textWorkerPending.delete(msg.id);
            p.reject(err);
          }
        }
      }
    };
    w.onerror = () => {
      textWorkerBroken = true;
      textWorkerReady = false;
      const err = new Error('AI text worker failed');
      for (const p of textWorkerPending.values()) p.reject(err);
      textWorkerPending.clear();
      try {
        w.terminate();
      } catch {
        // ignore
      }
      textWorker = null;
    };
    textWorker = w;
    return w;
  } catch {
    textWorkerBroken = true;
    return null;
  }
}

/**
 * Starts loading the SigLIP 2 text encoder inside a dedicated background Web Worker
 * right after startup, with ZERO UI-thread freeze!
 */
export function prewarmAiTextModelInBackground(): void {
  if (textWorkerReady || textWorkerPrewarmStarted || (textModel && textTokenizer)) return;
  const w = getOrCreateTextWorker();
  if (!w) return;
  textWorkerPrewarmStarted = true;
  const { repoId, remoteHost } = resolveModelTarget(currentModelId);
  const id = textWorkerReqId++;
  textWorkerPending.set(id, {
    resolve: () => {
      textWorkerReady = true;
    },
    reject: () => {
      // Allow retry when the user actually runs a search
      textWorkerPrewarmStarted = false;
    },
  });
  w.postMessage({ type: 'prewarm', id, repoId, remoteHost });
}

const promptVecCache = new Map<string, Float32Array>();

async function encodePrompts(prompts: string[]): Promise<Float32Array[]> {
  const missing = [...new Set(prompts.filter((p) => !promptVecCache.has(p)))];
  if (missing.length > 0) {
    const worker = getOrCreateTextWorker();
    if (worker) {
      if (!textWorkerReady) {
        setState({ loadingModel: true, modelProgress: 'AI検索モデル読込中...', error: null });
      }
      try {
        const { repoId, remoteHost } = resolveModelTarget(currentModelId);
        const id = textWorkerReqId++;
        const vectors = await new Promise<Float32Array[]>((resolve, reject) => {
          textWorkerPending.set(id, {
            resolve: (v) => resolve(v as Float32Array[]),
            reject,
          });
          worker.postMessage({ type: 'encode', id, repoId, remoteHost, prompts: missing });
        });
        for (let i = 0; i < missing.length; i++) {
          const vec = vectors[i];
          if (vec && vec.length > 0) {
            if (promptVecCache.size > 256) {
              const oldest = promptVecCache.keys().next().value;
              if (oldest !== undefined) promptVecCache.delete(oldest);
            }
            promptVecCache.set(missing[i], vec);
          }
        }
        setState({ ready: true, loadingModel: false, modelProgress: '', error: null });
        return prompts.map((p) => promptVecCache.get(p)!).filter(Boolean);
      } catch (err) {
        console.warn('AI text worker encode failed, falling back to main thread:', err);
        setState({ loadingModel: false, modelProgress: '' });
      }
    }

    await ensureTextModel(false);
    await enqueueTextInference(async () => {
      for (const prompt of missing) {
        if (promptVecCache.has(prompt)) continue;
        const inputs = textTokenizer([prompt], {
          padding: 'max_length',
          truncation: true,
          max_length: 64,
        });
        const output = await textModel(inputs);
        const data: Float32Array = output.pooler_output?.data ?? output.text_embeds?.data;
        if (data && data.length > 0) {
          if (promptVecCache.size > 256) {
            const oldest = promptVecCache.keys().next().value;
            if (oldest !== undefined) promptVecCache.delete(oldest);
          }
          promptVecCache.set(prompt, normalizeFloat(data));
        }
        await new Promise<void>((r) => window.setTimeout(r, 0));
      }
    });
  }
  return prompts.map((p) => promptVecCache.get(p)!).filter(Boolean);
}

function resolveVisualSpec(token: string): { spec: VisualQuerySpec; isCurated: boolean } {
  const canon = resolveCanonicalKey(token);
  if (canon && JA_VISUAL_SPECS[canon]) {
    return { spec: JA_VISUAL_SPECS[canon], isCurated: true };
  }
  const clean = token.normalize('NFKC').trim();
  // Never attach blanket negatives (like signs/statues) to arbitrary zero-shot queries:
  // otherwise searching for sign/statue/figure/streetscape queries literally subtracts itself!
  return {
    spec: {
      positives: [clean, `a photo of ${clean}`, `a close-up photo of ${clean}`],
    },
    isCurated: false,
  };
}

export function stopAiIndexing(): void {
  stopIndexingFlag = true;
  setState({ indexing: false });
}

export async function startAiIndexing(photos: PhotoItem[]): Promise<void> {
  if (state.indexing) return;
  await hydrateEmbeddingsFromDb();

  const targets = photos.filter((p) => {
    if (p.trashed || !p.thumbnailUrl) return false;
    const key = p.filePath || p.id;
    return !embeddings.has(key);
  });

  if (targets.length === 0) {
    setState({ indexing: false, indexedCount: embeddings.size, totalToIndex: 0 });
    return;
  }

  stopIndexingFlag = false;
  setState({
    indexing: true,
    totalToIndex: embeddings.size + targets.length,
    error: null,
  });

  try {
    await ensureVisionModel();
  } catch {
    setState({ indexing: false });
    return;
  }

  let lastUiNotifyMs = 0;
  for (let i = 0; i < targets.length; i++) {
    if (stopIndexingFlag) break;
    const photo = targets[i];
    const key = photo.filePath || photo.id;
    if (embeddings.has(key)) continue;

    try {
      const srcUrl = getCachedThumb(photo.thumbnailUrl)?.blobUrl || photo.thumbnailUrl;
      const image = await rawImageCtor.fromURL(srcUrl);
      const inputs = await imageProcessor(image);
      const output = await visionModel(inputs);
      const rawData: Float32Array | undefined =
        output.pooler_output?.data ?? output.image_embeds?.data;
      if (rawData && rawData.length >= 64) {
        const q = normalizeAndQuantize(rawData);
        embeddings.set(key, q);
        if (photo.filePath && window.pelagicApi?.savePhotoEmbedding) {
          void window.pelagicApi.savePhotoEmbedding(photo.filePath, int8ToBase64(q));
        }
        const now = performance.now();
        if (now - lastUiNotifyMs >= 300 || i === targets.length - 1) {
          lastUiNotifyMs = now;
          setState({ indexedCount: embeddings.size });
        }
      }
    } catch {
      // skip unreadable image
    }
    await new Promise<void>((r) => window.setTimeout(r, 12));
  }

  setState({ indexing: false, indexedCount: embeddings.size, totalToIndex: 0 });
}

/**
 * Scores a single visual token across all indexed candidates using:
 *   - Contrastive negative suppression (only when a curated spec defines safe negatives)
 *   - Global corpus background calibration (robust even inside tiny folders/dates/cities)
 *   - Monotonic Pseudo-Relevance Feedback (PRF) with dedicated PRF recall gate
 */
async function scoreSingleVisualToken(
  token: string,
  indexedKeys: string[],
  indexedEmbs: Int8Array[],
  strict: boolean
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const n = indexedKeys.length;
  if (n === 0) return result;

  const { spec, isCurated } = resolveVisualSpec(token);
  const negPrompts = spec.negatives && spec.negatives.length > 0 ? spec.negatives : [];
  const allPrompts = [...spec.positives, ...negPrompts];
  const allVecs = await encodePrompts(allPrompts);
  const posCount = spec.positives.length;
  const posVecs = allVecs.slice(0, posCount);
  const negVecs = allVecs.slice(posCount);
  if (posVecs.length === 0) return result;

  // Use global corpus sample for background mean/std/refPeak when searching a narrowed subset
  // (e.g. a 20-photo folder or a single date) so Z-scores never collapse or invert!
  const useGlobalBg = n < 512 && embeddings.size > n;
  const bgEmbs = useGlobalBg ? getGlobalBgSample() : indexedEmbs;
  const bgN = bgEmbs.length;

  // Compute max negative distractor similarity per image
  const maxNeg = new Float32Array(n);
  const bgMaxNeg = useGlobalBg ? new Float32Array(bgN) : maxNeg;
  if (negVecs.length > 0) {
    maxNeg.fill(-1);
    for (let v = 0; v < negVecs.length; v++) {
      const nv = negVecs[v];
      for (let i = 0; i < n; i++) {
        const s = dotInt8Float(indexedEmbs[i], nv);
        if (s > maxNeg[i]) maxNeg[i] = s;
      }
    }
    if (useGlobalBg) {
      bgMaxNeg.fill(-1);
      for (let v = 0; v < negVecs.length; v++) {
        const nv = negVecs[v];
        for (let i = 0; i < bgN; i++) {
          const s = dotInt8Float(bgEmbs[i], nv);
          if (s > bgMaxNeg[i]) bgMaxNeg[i] = s;
        }
      }
    }
  }

  // Score each positive sub-prompt independently (Max-of-Contrastive-Z)
  const bestZ = new Float32Array(n);
  const bestPosRaw = new Float32Array(n);
  const bestContrast = new Float32Array(n);
  const bestRatio = new Float32Array(n);
  bestZ.fill(-999);

  const contrastBuf = new Float32Array(n);
  const posBuf = new Float32Array(n);
  const bgContrastBuf = useGlobalBg ? new Float32Array(bgN) : contrastBuf;
  const bgPosBuf = useGlobalBg ? new Float32Array(bgN) : posBuf;

  // Native Japanese zero-shot queries produce slightly lower raw cosine than curated English prompts
  const minSubPromptPeak = isCurated ? 0.056 : 0.044;

  for (let v = 0; v < posVecs.length; v++) {
    const pv = posVecs[v];
    let localMaxPos = -1;
    for (let i = 0; i < n; i++) {
      const pos = dotInt8Float(indexedEmbs[i], pv);
      const negPenalty = negVecs.length > 0 ? Math.max(0, maxNeg[i]) * 0.25 : 0;
      const c = pos - negPenalty;
      posBuf[i] = pos;
      contrastBuf[i] = c;
      if (pos > localMaxPos) localMaxPos = pos;
    }

    let bgMaxPos = localMaxPos;
    if (useGlobalBg) {
      bgMaxPos = -1;
      for (let i = 0; i < bgN; i++) {
        const pos = dotInt8Float(bgEmbs[i], pv);
        const negPenalty = negVecs.length > 0 ? Math.max(0, bgMaxNeg[i]) * 0.25 : 0;
        bgPosBuf[i] = pos;
        bgContrastBuf[i] = pos - negPenalty;
        if (pos > bgMaxPos) bgMaxPos = pos;
      }
    }

    if (Math.max(localMaxPos, bgMaxPos) < minSubPromptPeak) continue;

    // Robust reference peak (5th-highest pos score on the calibration corpus, avoids 1 extreme close-up outlier)
    const topPos: number[] = [];
    for (let i = 0; i < bgN; i++) {
      const p = bgPosBuf[i];
      if (topPos.length < 5) {
        topPos.push(p);
        topPos.sort((a, b) => b - a);
      } else if (p > topPos[4]) {
        topPos[4] = p;
        topPos.sort((a, b) => b - a);
      }
    }
    const refPeak = Math.max(topPos.length >= 5 ? topPos[4] : bgMaxPos, localMaxPos * 0.85);

    // Robust background mean & std (exclude top 5% so large categories don't inflate std)
    const sortedC = Float32Array.from(bgContrastBuf).sort();
    const bgEnd = bgN <= 10 ? bgN : Math.floor(bgN * 0.95);
    let bgSum = 0;
    for (let i = 0; i < bgEnd; i++) bgSum += sortedC[i];
    const mean = bgSum / bgEnd;
    let bgVarSum = 0;
    for (let i = 0; i < bgEnd; i++) {
      const d = sortedC[i] - mean;
      bgVarSum += d * d;
    }
    const std = Math.max(0.012, Math.sqrt(bgVarSum / bgEnd));

    for (let i = 0; i < n; i++) {
      const z = (contrastBuf[i] - mean) / std;
      if (z > bestZ[i]) {
        bestZ[i] = z;
        bestPosRaw[i] = posBuf[i];
        bestContrast[i] = contrastBuf[i];
        bestRatio[i] = refPeak > 1e-6 ? posBuf[i] / refPeak : 0;
      }
    }
  }

  // Step 2: Pseudo-Relevance Feedback (PRF / Visual Query Expansion)
  // Pick the 2..5 most ultra-confident text hits as visual seeds, compute their centered image
  // centroid, and softly boost visually matching photos that also have mild text agreement.
  const minSeedPos = isCurated ? 0.078 : 0.064;
  const minSeedContrast = negVecs.length > 0 ? 0.028 : minSeedPos;
  const seedCandidates: Array<{ idx: number; z: number }> = [];
  for (let i = 0; i < n; i++) {
    if (bestZ[i] >= 3.3 && bestPosRaw[i] >= minSeedPos && bestContrast[i] >= minSeedContrast) {
      seedCandidates.push({ idx: i, z: bestZ[i] });
    }
  }
  const prfZ = new Float32Array(n);
  let hasPrf = false;
  if (seedCandidates.length >= 2) {
    seedCandidates.sort((a, b) => b.z - a.z);
    const seeds = seedCandidates.slice(0, 5);
    const centered = ensureCenteredEmbeddings();
    const firstSeedVec = centered.get(indexedKeys[seeds[0].idx]);
    if (firstSeedVec) {
      const dim = firstSeedVec.length;
      const centroid = new Float32Array(dim);
      let used = 0;
      for (const s of seeds) {
        const sv = centered.get(indexedKeys[s.idx]);
        if (!sv || sv.length !== dim) continue;
        for (let d = 0; d < dim; d++) centroid[d] += sv[d] / 127;
        used++;
      }
      if (used >= 2) {
        const normCentroid = normalizeFloat(centroid);
        const prfRaw = new Float32Array(n);
        for (let i = 0; i < n; i++) {
          const cv = centered.get(indexedKeys[i]);
          prfRaw[i] = cv ? dotInt8Float(cv, normCentroid) : 0;
        }
        let sortedPrf: Float32Array;
        if (useGlobalBg && centered.size > n) {
          const cBg = getGlobalCenteredBgSample(centered);
          const bgPrf = new Float32Array(cBg.length);
          for (let i = 0; i < cBg.length; i++) bgPrf[i] = dotInt8Float(cBg[i], normCentroid);
          sortedPrf = bgPrf.sort();
        } else {
          sortedPrf = Float32Array.from(prfRaw).sort();
        }
        const bgEnd =
          sortedPrf.length <= 10 ? sortedPrf.length : Math.floor(sortedPrf.length * 0.95);
        let pSum = 0;
        for (let i = 0; i < bgEnd; i++) pSum += sortedPrf[i];
        const pMean = pSum / bgEnd;
        let pVar = 0;
        for (let i = 0; i < bgEnd; i++) {
          const d = sortedPrf[i] - pMean;
          pVar += d * d;
        }
        const pStd = Math.max(0.04, Math.sqrt(pVar / bgEnd));
        for (let i = 0; i < n; i++) {
          prfZ[i] = (prfRaw[i] - pMean) / pStd;
        }
        hasPrf = true;
      }
    }
  }

  const sensZ = currentSensitivity === 'precision' ? 0.35 : currentSensitivity === 'recall' ? -0.35 : 0;
  const sensRatio = currentSensitivity === 'precision' ? 0.06 : currentSensitivity === 'recall' ? -0.08 : 0;
  const sensPos = currentSensitivity === 'precision' ? 0.008 : currentSensitivity === 'recall' ? -0.008 : 0;

  const posMain = Math.max(0.036, (isCurated ? 0.060 : 0.048) + sensPos);
  const posPrf = Math.max(0.032, (isCurated ? 0.052 : 0.042) + sensPos * 0.75);
  const contrastMain = negVecs.length > 0 ? Math.max(0.012, 0.020 + sensPos * 0.5) : posMain;
  const contrastPrf = negVecs.length > 0 ? Math.max(0.008, 0.014 + sensPos * 0.5) : posPrf;

  const ranked: Array<{
    key: string;
    z: number;
    pos: number;
    contrast: number;
    ratio: number;
    prfConfirmed: boolean;
  }> = [];
  const minPreZ = Math.max(1.2, (strict ? 1.75 : 1.5) + sensZ * 0.6);
  for (let i = 0; i < n; i++) {
    const textZ = bestZ[i];
    const prfConfirmed =
      hasPrf &&
      prfZ[i] >= 2.6 &&
      textZ >= 1.45 &&
      bestPosRaw[i] >= posPrf &&
      bestContrast[i] >= contrastPrf;
    const blendedZ =
      hasPrf && textZ >= 1.45 && bestPosRaw[i] >= posPrf && bestContrast[i] >= contrastPrf
        ? 0.72 * textZ + 0.28 * Math.max(0, prfZ[i])
        : textZ;
    // Monotonic PRF boost: NEVER penalize a strong text match; only boost genuine visual matches!
    const effZ = Math.max(textZ, blendedZ);
    if (effZ >= minPreZ && bestPosRaw[i] >= posPrf && bestContrast[i] >= contrastPrf) {
      ranked.push({
        key: indexedKeys[i],
        z: effZ,
        pos: bestPosRaw[i],
        contrast: bestContrast[i],
        ratio: bestRatio[i],
        prfConfirmed,
      });
    }
  }
  ranked.sort((a, b) => b.z - a.z);

  const zMain = Math.max(1.5, (strict ? 2.3 : 1.9) + sensZ);
  const ratioMain = Math.max(0.32, (strict ? 0.52 : 0.44) + sensRatio);
  const ratioPrf = Math.max(0.28, (strict ? 0.44 : 0.38) + sensRatio);
  const maxHits = strict ? 400 : 500;

  for (let i = 0; i < ranked.length && result.size < maxHits; i++) {
    const { key, z, pos, contrast, ratio, prfConfirmed } = ranked[i];
    if (z >= zMain && pos >= posMain && contrast >= contrastMain && ratio >= ratioMain) {
      result.set(key, z);
    } else if (
      prfConfirmed &&
      z >= zMain - 0.15 &&
      pos >= posPrf &&
      contrast >= contrastPrf &&
      ratio >= ratioPrf
    ) {
      // Allow PRF-confirmed visual matches to pass with a gentler text-ratio gate (Recall++)
      result.set(key, z);
    } else if (
      result.size < 16 &&
      z >= zMain - 0.45 &&
      pos >= posPrf &&
      contrast >= contrastPrf &&
      ratio >= 0.46
    ) {
      result.set(key, z);
    }
  }
  return result;
}

/**
 * Zero-shot free-text semantic search (Google Photos style).
 * Supports multi-token visual queries (e.g. "night shrine", "sea sunset", "ramen gyoza") by evaluating
 * each token independently with contrastive negative suppression and intersecting the results.
 */
export async function runAiSemanticSearch(
  queryOrTokens: string | string[],
  candidates: PhotoItem[]
): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  const tokens = (Array.isArray(queryOrTokens) ? queryOrTokens : queryOrTokens.split(/\s+/))
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0 || candidates.length === 0) return result;
  if (hydratePromise || !dbLoaded) {
    await hydrateEmbeddingsFromDb();
  }
  if (embeddings.size === 0) return result;

  activeSearchCount++;
  setState({ searching: true, error: null });
  // Yield a paint frame so the UI spinner renders immediately BEFORE synchronous ONNX WASM inference!
  await new Promise<void>((r) => requestAnimationFrame(() => window.setTimeout(r, 16)));
  try {
    const indexedKeys: string[] = [];
    const indexedEmbs: Int8Array[] = [];
    for (let i = 0; i < candidates.length; i++) {
      const key = candidates[i].filePath || candidates[i].id;
      const emb = embeddings.get(key);
      if (!emb) continue;
      indexedKeys.push(key);
      indexedEmbs.push(emb);
    }
    if (indexedKeys.length === 0) return result;

    if (tokens.length === 1) {
      return await scoreSingleVisualToken(tokens[0], indexedKeys, indexedEmbs, true);
    }

    // Multi-token visual intersection: score each token slightly more permissively, then intersect
    const perTokenMaps: Array<Map<string, number>> = [];
    for (const tok of tokens) {
      const m = await scoreSingleVisualToken(tok, indexedKeys, indexedEmbs, false);
      perTokenMaps.push(m);
    }
    const first = perTokenMaps[0];
    for (const [key, s0] of first.entries()) {
      let prod = Math.max(0.01, s0);
      let ok = true;
      for (let t = 1; t < perTokenMaps.length; t++) {
        const st = perTokenMaps[t].get(key);
        if (st === undefined) {
          ok = false;
          break;
        }
        prod *= Math.max(0.01, st);
      }
      if (ok) {
        result.set(key, Math.pow(prod, 1 / perTokenMaps.length));
      }
    }
    return result;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setState({ error: `検索に失敗しました: ${msg}` });
    return result;
  } finally {
    activeSearchCount = Math.max(0, activeSearchCount - 1);
    if (activeSearchCount === 0) setState({ searching: false });
  }
}

/**
 * Instant Image-to-Image visual similarity search (Pinterest / Eagle style).
 * Uses corpus mean-centered embeddings so similarity captures actual shared subject & composition
 * rather than generic camera/indoor lighting bias (< 5ms for 17k photos, zero ONNX inference!).
 */
export function findSimilarPhotos(
  sourcePhotoKey: string,
  candidates: PhotoItem[],
  maxResults = 60
): Map<string, number> {
  const result = new Map<string, number>();
  const centered = ensureCenteredEmbeddings();
  const srcVec = centered.get(sourcePhotoKey);
  if (!srcVec || candidates.length === 0) return result;

  const scored: Array<{ key: string; sim: number }> = [];
  let sum = 0;
  let otherCount = 0;
  for (let i = 0; i < candidates.length; i++) {
    const key = candidates[i].filePath || candidates[i].id;
    const vec = centered.get(key);
    if (!vec) continue;
    if (key === sourcePhotoKey) {
      scored.push({ key, sim: 1.01 });
      continue;
    }
    const sim = dotInt8Int8(srcVec, vec);
    scored.push({ key, sim });
    sum += sim;
    otherCount++;
  }
  if (scored.length === 0) return result;

  let mean = 0;
  let std = 0.1;
  if (otherCount < 200 && centered.size > otherCount) {
    const bg = getGlobalCenteredBgSample(centered);
    const sims = new Float32Array(bg.length);
    for (let i = 0; i < bg.length; i++) sims[i] = dotInt8Int8(srcVec, bg[i]);
    sims.sort();
    const bgEnd = sims.length <= 10 ? sims.length : Math.floor(sims.length * 0.95);
    let bgSum = 0;
    for (let i = 0; i < bgEnd; i++) bgSum += sims[i];
    mean = bgSum / bgEnd;
    let bgVar = 0;
    for (let i = 0; i < bgEnd; i++) {
      const d = sims[i] - mean;
      bgVar += d * d;
    }
    std = Math.max(0.04, Math.sqrt(bgVar / bgEnd));
  } else {
    mean = otherCount > 0 ? sum / otherCount : 0;
    let varSum = 0;
    for (let i = 0; i < scored.length; i++) {
      if (scored[i].key === sourcePhotoKey) continue;
      const d = scored[i].sim - mean;
      varSum += d * d;
    }
    std = Math.max(0.04, otherCount > 0 ? Math.sqrt(varSum / otherCount) : 0.1);
  }

  scored.sort((a, b) => b.sim - a.sim);

  for (let i = 0; i < scored.length && result.size < maxResults; i++) {
    const { key, sim } = scored[i];
    if (key === sourcePhotoKey) {
      result.set(key, 100);
      continue;
    }
    const z = (sim - mean) / std;
    if (z >= 2.2 && sim >= 0.18) {
      result.set(key, z);
    } else if (result.size < 18 && z >= 1.6 && sim >= 0.12) {
      result.set(key, z);
    } else if (z < 1.6) {
      break;
    }
  }
  return result;
}
