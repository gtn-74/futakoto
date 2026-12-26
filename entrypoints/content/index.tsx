import { createRoot, type Root } from 'react-dom/client';
import { createShadowRootUi } from 'wxt/utils/content-script-ui/shadow-root';
import { fk } from './controller';
import { OverlayApp, PanelApp } from './ui';
import './style.css';

export default defineContentScript({
  matches: ['https://www.youtube.com/*', 'https://www.netflix.com/*'],
  runAt: 'document_start',
  cssInjectionMode: 'ui',
  async main(ctx) {
    let uiPromise: Promise<void> | null = null;

    // UIは動画ページに入ってから作る(document_start時点ではプレイヤーが無い)。
    const ensureUi = () => {
      uiPromise ??= (async () => {
        // document_start直後は<body>がまだ無いことがある。
        if (!document.body) {
          await new Promise<void>((resolve) => {
            const check = () => (document.body ? resolve() : requestAnimationFrame(check));
            check();
          });
        }
        const overlayUi = await createShadowRootUi(ctx, {
          name: 'futakoto-overlay',
          position: 'inline',
          anchor: 'body',
          onMount(container) {
            const root = createRoot(container);
            root.render(<OverlayApp />);
            return root;
          },
          onRemove(root?: Root) { root?.unmount(); },
        });
        const panelUi = await createShadowRootUi(ctx, {
          name: 'futakoto-panel',
          position: 'inline',
          anchor: 'body',
          onMount(container) {
            fk.panelContainer = container;
            const root = createRoot(container);
            root.render(<PanelApp />);
            return root;
          },
          onRemove(root?: Root) { root?.unmount(); },
        });
        overlayUi.mount();
        panelUi.mount();
        // ホストはプレイヤー全面に重ねる。クリックは子要素(overlay/panel)だけが受ける。
        // WXTの :host{all:initial !important} に負けないよう important で付ける。
        const hostStyle = (host: HTMLElement, css: Record<string, string>) => {
          for (const [k, v] of Object.entries(css)) host.style.setProperty(k, v, 'important');
        };
        hostStyle(overlayUi.shadowHost, { position: 'absolute', inset: '0', 'pointer-events': 'none', 'z-index': '60' });
        hostStyle(panelUi.shadowHost, fk.isNetflix
          ? { position: 'absolute', inset: '0', 'pointer-events': 'none', 'z-index': '80' }
          : { display: 'block' }); // YouTubeではパネルは右カラムに通常配置する。
        fk.overlayHost = overlayUi.shadowHost;
        fk.panelHost = panelUi.shadowHost;
        fk.mount();
      })().catch((e) => { uiPromise = null; console.error('Futakoto UI mount failed', e); });
      return uiPromise;
    };

    fk.onNeedUi = () => { void ensureUi(); };
    await fk.init();
  },
});
