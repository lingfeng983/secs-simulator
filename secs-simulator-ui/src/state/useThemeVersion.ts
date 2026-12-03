import { useEffect, useRef, useState } from 'react';

/**
 * 主题版本号：主题/密度/主色一切换就 +1。
 *
 * <p>canvas 里的曲线是用 getComputedStyle 取色画的，CSS 令牌换了颜色
 * 它不会自动重绘——订阅这个版本号，把主题变化变成一次显式重画。</p>
 *
 * <p>主色写在 {@code data-accent} 上（不是 data-theme），字号缩放写在
 * 内联的 {@code --font-scale} 上：这两样也得让画布重画，否则换了主色，
 * 曲线还是旧颜色。</p>
 */
export function useThemeVersion(): number {
  const [version, setVersion] = useState(0);
  /* 上次看到的字号缩放：只有它变了才需要因为 style 变化而重画 */
  const fontScaleRef = useRef('');

  useEffect(() => {
    const bump = () => setVersion((previous) => previous + 1);
    const observer = new MutationObserver((records) => {
      let styleChanged = false;
      for (const record of records) {
        if (record.attributeName === 'style') {
          styleChanged = true;
          continue;
        }
        /* data-theme / data-density / data-accent：画布要重画 */
        bump();
        return;
      }
      if (!styleChanged) {
        return;
      }
      /* style 里混着别的东西（colorScheme、--gap…）：只有字号缩放变了才算 */
      const scale = document.documentElement.style.getPropertyValue('--font-scale');
      if (scale !== fontScaleRef.current) {
        fontScaleRef.current = scale;
        bump();
      }
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme', 'data-density', 'data-accent', 'style'],
    });
    fontScaleRef.current = document.documentElement.style.getPropertyValue('--font-scale');
    return () => observer.disconnect();
  }, []);

  return version;
}
