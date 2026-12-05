import { useEffect, useRef, useState } from 'react';
import { ImageSquare } from '@phosphor-icons/react';
import { errorText, fetchPackageImage } from './api';
import { whenImageVisible } from './imagePreview';

export function PackageImagePreview({ file, path, className = 'package-thumbnail' }: { file?: File; path?: string; className?: string }) {
  const [url, setUrl] = useState(''), [problem, setProblem] = useState(''), [attempt, setAttempt] = useState(0);
  const previewElement = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    setUrl(''); setProblem('');
    return whenImageVisible(file ? null : previewElement.current, () => {
      const controller = new AbortController(); let preview = '';
      const source = file ? Promise.resolve(file) : path ? fetchPackageImage(path, controller.signal) : null;
      if (source) void source.then(blob => {
        if (!controller.signal.aborted) { preview = URL.createObjectURL(blob); setUrl(preview); }
      }).catch(error => { if (!controller.signal.aborted) setProblem(errorText(error)); });
      return () => { controller.abort(); if (preview) URL.revokeObjectURL(preview); };
    });
  }, [file, path, attempt]);
  return <span ref={previewElement} style={{ display: 'inline-block' }}>
    {url ? <img className={className} src={url} alt="套餐商品参考图" />
      : problem ? <button type="button" className="text-button package-row-action" title={problem} onClick={() => setAttempt(attempt + 1)}>重试</button>
        : <span className="package-thumbnail package-thumbnail-empty" aria-label={file || path ? '正在读取图片' : '未选图片'}><ImageSquare aria-hidden="true" /></span>}
  </span>;
}
