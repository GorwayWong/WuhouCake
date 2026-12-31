import { fetchOrderImage } from './api.ts';

export function imageFileError(file: File): string {
  if (!['image/jpeg', 'image/png'].includes(file.type)) return '仅支持 JPG/PNG 图片，暂不支持 HEIC/WebP。';
  if (file.size === 0) return '图片为空，请重新选择。';
  return file.size > 5 * 1024 * 1024 ? '单张图片不能超过 5 MiB。' : '';
}

// 每个可见图片拥有独立资源；订单切换和移除时终止读取并释放对象 URL。
export function loadImagePreview(orderId: string, imageId: string, ready: (url: string) => void, failed: (error: unknown) => void): () => void {
  return loadBlobPreview(signal => fetchOrderImage(orderId, imageId, signal), ready, failed);
}

export function loadBlobPreview(load: (signal: AbortSignal) => Promise<Blob>, ready: (url: string) => void, failed: (error: unknown) => void): () => void {
  const request = new AbortController();
  let url: string | undefined;
  void load(request.signal).then(blob => {
    if (request.signal.aborted) return;
    url = URL.createObjectURL(blob);
    ready(url);
  }).catch(error => { if (!request.signal.aborted) failed(error); });
  return () => { request.abort(); if (url) URL.revokeObjectURL(url); };
}

const draftThumbnailMaxEdge = 640;
let draftThumbnailQueue = Promise.resolve();

// 同批暂存图片可能同时进入可见区域。串行读取和解码，避免同时持有多张原图的像素。
export function readDraftThumbnail(readFile: () => Promise<Blob | undefined>, signal: AbortSignal): Promise<Blob> {
  const thumbnail = draftThumbnailQueue.then(async () => {
    signal.throwIfAborted();
    const file = await readFile();
    signal.throwIfAborted();
    if (!file) throw new Error('暂存图片文件缺失');

    const canvas = document.createElement('canvas');
    try {
      const bitmap = await createImageBitmap(file);
      try {
        signal.throwIfAborted();
        const scale = Math.min(1, draftThumbnailMaxEdge / Math.max(bitmap.width, bitmap.height));
        canvas.width = Math.max(1, Math.round(bitmap.width * scale));
        canvas.height = Math.max(1, Math.round(bitmap.height * scale));
        const context = canvas.getContext('2d');
        if (!context) throw new Error('无法创建图片预览画布');
        context.imageSmoothingQuality = 'high';
        context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      } finally {
        bitmap.close();
      }
      return await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(blob => {
          if (blob) resolve(blob);
          else reject(new Error('无法生成图片缩略图'));
        }, file.type, 0.85);
      });
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  });
  draftThumbnailQueue = thumbnail.then(() => {}, () => {});
  return thumbnail;
}

/** Defer reading the image itself until it approaches the viewport. */
export function whenImageVisible(element: Element | null, load: () => () => void): () => void {
  if (!element || typeof IntersectionObserver === 'undefined') return load();
  let active = true;
  let stop: (() => void) | undefined;
  const observer = new IntersectionObserver(entries => {
    if (!active || !entries.some(entry => entry.isIntersecting)) return;
    active = false;
    observer.disconnect();
    stop = load();
  }, { rootMargin: '120px' });
  observer.observe(element);
  return () => { active = false; observer.disconnect(); stop?.(); };
}
