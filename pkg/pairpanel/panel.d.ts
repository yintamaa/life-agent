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

interface NearbyHub {
  ID: string;
  Address: string;
  Path: string;
  Device?: string;
  Method?: string;
  Pin?: string;
  Machine?: string;
  Display?: string;
}
export function matchesNearbyCode(raw: string, address: string): boolean;
export function personalMethod(row: NearbyHub): boolean;
export function samePersonalHub(row: NearbyHub, selected: NearbyHub | null): boolean;
