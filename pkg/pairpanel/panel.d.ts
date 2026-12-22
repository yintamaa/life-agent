/** Mount the package's static panel.html and panel.css in a fresh shadow root. */
export function mountPairPanel(root: ShadowRoot, routes: {
  api: string;
  nodeApi: string;
  node: boolean;
  hostHref: string;
  nodeHref: string;
  navigate(node: boolean): void;
  language: string;
}): {
  setLanguage(english: boolean): void;
  dispose(): void;
};
