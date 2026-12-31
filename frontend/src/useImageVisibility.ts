import { useEffect, useRef, useState } from 'react';

/** 提前加载视口附近的图片。离屏后调用方释放资源，容器保留原来的位置。 */
export function useImageVisibility<T extends HTMLElement>(margin: number) {
  const element = useRef<T>(null);
  const [nearby, setNearby] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (!element.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => {
      setNearby(entries[entries.length - 1].isIntersecting);
    }, { rootMargin: `${margin}px` });
    observer.observe(element.current);
    return () => observer.disconnect();
  }, [margin]);
  return [element, nearby] as const;
}
