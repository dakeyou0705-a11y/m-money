// =============================================================
// ocr.js : 画像の文字を、この端末の中で読み取る【STEP 7-2】
//
// ・文字の読み取りには Tesseract.js を使います（vendor/tesseract/ に置いたファイルだけを読み込みます）。
//   外部のサーバー（CDN など）には通信しません。料金・APIキーも不要です。
// ・読み取りの部品は、画像入力を初めて使うときにだけ読み込みます（ふだんのアプリの起動は重くなりません）。
// ・画像は読み取りのためにメモリの中で使うだけで、保存も送信もしません。
// ・読み取る前に、画像を「回転・大きさの調整・白黒（グレー）・コントラストの調整」して読みやすくします。
//   暗い背景に白い文字の画面（ダークモード）は、白黒を反転してから読みます。
// =============================================================

const VENDOR = new URL('../vendor/tesseract/', import.meta.url);
const MAX_SIDE = 2400; // 読み取る画像の長い辺の最大（大きすぎると遅く、メモリも使うため）
const MIN_SIDE = 1200; // 小さい画像は、この大きさまで拡大する（文字が小さいと読み間違いやすいため）
const MAX_UPSCALE = 2;

let workerPromise = null;
let progressHandler = null;

/** 読み取りの部品を用意する（1回目だけ読み込み、あとは使い回す） */
function getWorker() {
  if (!workerPromise) {
    workerPromise = (async () => {
      const { default: Tesseract } = await import(new URL('tesseract.esm.min.js', VENDOR).href);
      const worker = await Tesseract.createWorker('jpn', Tesseract.OEM.LSTM_ONLY, {
        workerPath: new URL('worker.min.js', VENDOR).href,
        corePath: new URL('core/', VENDOR).href, // 端末の性能に合うエンジン（3つのうち1つ）を自動で選ぶ
        langPath: new URL('lang', VENDOR).href, // jpn.traineddata.gz
        gzip: true,
        workerBlobURL: false,
        logger: (message) => progressHandler?.(message),
      });
      // 1列に並んだ文字（レシート・アプリの画面）として読む。空白の位置もなるべく残す（金額の列を分けるため）
      await worker.setParameters({
        tessedit_pageseg_mode: Tesseract.PSM.SINGLE_COLUMN,
        preserve_interword_spaces: '1',
      });
      return worker;
    })().catch((error) => {
      workerPromise = null; // 失敗したときは、次にもう一度やり直せるようにする
      throw error;
    });
  }
  return workerPromise;
}

/** 読み取りの部品を片付ける（画像入力の画面を閉じたとき。メモリを空けるため） */
export async function releaseOcr() {
  const pending = workerPromise;
  workerPromise = null;
  if (!pending) return;
  try {
    const worker = await pending;
    await worker.terminate();
  } catch {
    // 読み込みに失敗していた場合は、片付けるものがない
  }
}

/* ---------------- 画像の下ごしらえ ---------------- */

/** 画像ファイルを読み込む（写真の向きの情報も使う） */
async function loadBitmap(file) {
  if (window.createImageBitmap) {
    try {
      return await createImageBitmap(file, { imageOrientation: 'from-image' });
    } catch {
      // 古いブラウザは下の方法で読む
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 画像を、大きさ（scale 倍）を変えて、右回りに rotation 度回した canvas に描く */
function drawRotated(source, rotation, scale, options) {
  const w = Math.max(1, Math.round(source.width * scale));
  const h = Math.max(1, Math.round(source.height * scale));
  const turned = rotation === 90 || rotation === 270;
  const canvas = document.createElement('canvas');
  canvas.width = turned ? h : w;
  canvas.height = turned ? w : h;
  const g = canvas.getContext('2d', options);
  g.fillStyle = '#fff';
  g.fillRect(0, 0, canvas.width, canvas.height);
  g.translate(canvas.width / 2, canvas.height / 2);
  g.rotate((rotation * Math.PI) / 180);
  g.imageSmoothingQuality = 'high';
  g.drawImage(source, -w / 2, -h / 2, w, h);
  g.setTransform(1, 0, 0, 1, 0, 0);
  return { canvas, g };
}

/**
 * 画面に表示する見本の画像（回転と縮小だけ。白黒にはしない）
 * 戻り値：canvas
 */
export async function makePreview(file, rotation = 0, maxSide = 900) {
  const source = await loadBitmap(file);
  try {
    if (!source.width || !source.height) throw new Error('画像を読み込めませんでした。');
    return drawRotated(source, rotation, Math.min(1, maxSide / Math.max(source.width, source.height))).canvas;
  } finally {
    source.close?.();
  }
}

/**
 * 読み取りやすい画像にする
 * rotation：右回りに回す角度（0 / 90 / 180 / 270）
 * 戻り値：canvas
 */
export async function prepareImage(file, rotation = 0) {
  const source = await loadBitmap(file);
  const width = source.width;
  const height = source.height;
  if (!width || !height) {
    source.close?.();
    throw new Error('画像を読み込めませんでした。');
  }
  const longSide = Math.max(width, height);
  let scale = Math.min(1, MAX_SIDE / longSide);
  if (longSide < MIN_SIDE) scale = Math.min(MAX_UPSCALE, MIN_SIDE / longSide);
  const { canvas, g } = drawRotated(source, rotation, scale, { willReadFrequently: true });
  source.close?.();

  // 白黒（グレー）にして、明るさの幅を広げる（薄いレシートの文字を濃くする）
  const image = g.getImageData(0, 0, canvas.width, canvas.height);
  const px = image.data;
  const histogram = new Uint32Array(256);
  let sum = 0;
  for (let i = 0; i < px.length; i += 4) {
    const v = Math.round(0.299 * px[i] + 0.587 * px[i + 1] + 0.114 * px[i + 2]);
    px[i] = v;
    histogram[v] += 1;
    sum += v;
  }
  const count = px.length / 4;
  const invert = sum / count < 110; // 暗い画面（ダークモード）は反転する
  const percentile = (p) => {
    let acc = 0;
    for (let v = 0; v < 256; v += 1) {
      acc += histogram[v];
      if (acc >= count * p) return v;
    }
    return 255;
  };
  const low = percentile(0.02);
  const high = percentile(0.98);
  const range = Math.max(1, high - low);
  for (let i = 0; i < px.length; i += 4) {
    let v = Math.max(0, Math.min(255, Math.round(((px[i] - low) * 255) / range)));
    if (invert) v = 255 - v;
    px[i] = v;
    px[i + 1] = v;
    px[i + 2] = v;
    px[i + 3] = 255;
  }
  g.putImageData(image, 0, 0);
  return canvas;
}

/* ---------------- 読み取り ---------------- */

const STATUS_TEXT = {
  'loading tesseract core': '読み取りの部品を準備しています',
  'initializing tesseract': '読み取りの部品を準備しています',
  'initialized tesseract': '読み取りの部品を準備しています',
  'loading language traineddata': '日本語の文字データを読み込んでいます',
  'loaded language traineddata': '日本語の文字データを読み込んでいます',
  'initializing api': '読み取りの準備をしています',
  'initialized api': '読み取りの準備をしています',
  'recognizing text': '文字を読み取っています',
};

/**
 * 画像の文字を読み取る
 * onProgress({ text, ratio }) … 進み具合（ratio は 0〜1。分からないときは null）
 * 戻り値：{ text（読み取った文字）, confidence（読み取りの自信 0〜100） }
 */
export async function recognizeImage(file, { rotation = 0, onProgress = () => {} } = {}) {
  onProgress({ text: '画像を準備しています', ratio: null });
  const canvas = await prepareImage(file, rotation);
  progressHandler = (m) => {
    const text = STATUS_TEXT[m.status];
    if (text) onProgress({ text, ratio: m.status === 'recognizing text' ? m.progress : null });
  };
  try {
    const worker = await getWorker();
    const { data } = await worker.recognize(canvas);
    return { text: data.text || '', confidence: Math.round(data.confidence || 0) };
  } finally {
    progressHandler = null;
    canvas.width = 0; // メモリを早めに空ける
    canvas.height = 0;
  }
}
