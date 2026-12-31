import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { OrderImage } from './types';
import { readQuery } from './api';
import { loadImagePreview } from './imagePreview';
import { useImageVisibility } from './useImageVisibility';

export function ProductionThumbnail({ orderId, itemId }: { orderId: string; itemId?: string }) {
  const [element, visible] = useImageVisibility<HTMLDivElement>(240);
  // 离屏后卸载查询订阅，停止该卡片的定时补读，保留固定尺寸供滚动定位。
  return <div ref={element} className="production-thumbnail">
    {visible && <VisibleThumbnail orderId={orderId} itemId={itemId} />}
  </div>;
}

function VisibleThumbnail({ orderId, itemId }: { orderId: string; itemId?: string }) {
  const images = useQuery({ queryKey: ['order', orderId, 'images'],
    queryFn: ({ signal }) => readQuery<OrderImage[]>(`/orders/${orderId}/images`, signal) });
  const first = images.data?.find(image => itemId && image.itemId === itemId) || images.data?.find(image => image.itemId == null);
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setUrl(''); setFailed(false);
    if (first) return loadImagePreview(orderId, first.imageId, setUrl, () => setFailed(true));
  }, [orderId, first?.imageId]);
  return url && !failed ? <img src={url} alt="订单款式参考" decoding="async" onError={() => setFailed(true)} />
    : <span>{images.isPending ? '读取款式图片…' : images.error || failed ? '图片暂不可用' : first ? '读取图片…' : '暂无款式图片'}</span>;
}
