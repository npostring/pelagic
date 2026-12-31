// Dedicated background Web Worker for SigLIP 2 text model loading & query embedding.
// Keeps the main UI thread 100% responsive (0ms freeze) when pre-warming the ~500MB WASM model at startup!

const workerSelf = self as unknown as {
  postMessage: (msg: unknown, transfer?: Transferable[]) => void;
  onmessage: ((ev: MessageEvent<WorkerRequest>) => void) | null;
};

type WorkerRequest =
  | { type: 'prewarm'; id: number; repoId: string; remoteHost: string }
  | { type: 'encode'; id: number; repoId: string; remoteHost: string; prompts: string[] }
  | { type: 'reset' };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let textTokenizer: any = null;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let textModel: any = null;
let loadedKey = '';
let loadPromise: Promise<void> | null = null;
let queue: Promise<unknown> = Promise.resolve();

function normalizeFloat(vec: Float32Array): Float32Array {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const invNorm = sumSq > 1e-12 ? 1 / Math.sqrt(sumSq) : 1;
  const out = new Float32Array(vec.length);
  for (let i = 0; i < vec.length; i++) out[i] = vec[i] * invNorm;
  return out;
}

async function ensureLoaded(repoId: string, remoteHost: string): Promise<void> {
  const key = `${remoteHost}|${repoId}`;
  if (textModel && textTokenizer && loadedKey === key) return;
  if (loadPromise && loadedKey === key) return loadPromise;

  loadedKey = key;
  textModel = null;
  textTokenizer = null;

  loadPromise = (async () => {
    try {
      const tf = await import('@huggingface/transformers');
      tf.env.allowLocalModels = false;
      tf.env.useBrowserCache = true;
      tf.env.remoteHost = remoteHost;

      const progress_callback = (p: { status?: string; progress?: number }) => {
        if (p.status === 'progress' && typeof p.progress === 'number') {
          workerSelf.postMessage({ type: 'progress', progress: Math.round(p.progress) });
        }
      };

      const [tok, model] = await Promise.all([
        tf.AutoTokenizer.from_pretrained(repoId, { progress_callback }),
        tf.SiglipTextModel.from_pretrained(repoId, {
          device: 'wasm',
          dtype: 'q8',
          progress_callback,
        }),
      ]);
      if (loadedKey !== key) return;
      textTokenizer = tok;
      textModel = model;
      workerSelf.postMessage({ type: 'ready' });
    } catch (err) {
      if (loadedKey === key) {
        loadedKey = '';
      }
      throw err;
    } finally {
      loadPromise = null;
    }
  })();

  return loadPromise;
}

function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => undefined);
  return next;
}

workerSelf.onmessage = (ev: MessageEvent<WorkerRequest>) => {
  const msg = ev.data;
  if (!msg) return;

  if (msg.type === 'reset') {
    loadedKey = '';
    textTokenizer = null;
    textModel = null;
    loadPromise = null;
    return;
  }

  if (msg.type === 'prewarm') {
    void ensureLoaded(msg.repoId, msg.remoteHost)
      .then(() => {
        workerSelf.postMessage({ type: 'prewarm_done', id: msg.id });
      })
      .catch((err) => {
        workerSelf.postMessage({
          type: 'error',
          id: msg.id,
          message: err instanceof Error ? err.message : String(err),
        });
      });
    return;
  }

  if (msg.type === 'encode') {
    void enqueue(async () => {
      await ensureLoaded(msg.repoId, msg.remoteHost);
      const vectors: Float32Array[] = [];
      const transfers: Transferable[] = [];
      for (const prompt of msg.prompts) {
        const inputs = textTokenizer([prompt], {
          padding: 'max_length',
          truncation: true,
          max_length: 64,
        });
        const output = await textModel(inputs);
        const data: Float32Array | undefined = output.pooler_output?.data ?? output.text_embeds?.data;
        const norm = data && data.length > 0 ? normalizeFloat(data) : new Float32Array(0);
        vectors.push(norm);
        if (norm.buffer instanceof ArrayBuffer) {
          transfers.push(norm.buffer);
        }
      }
      workerSelf.postMessage({ type: 'encoded', id: msg.id, vectors }, transfers);
    }).catch((err) => {
      workerSelf.postMessage({
        type: 'error',
        id: msg.id,
        message: err instanceof Error ? err.message : String(err),
      });
    });
  }
};
