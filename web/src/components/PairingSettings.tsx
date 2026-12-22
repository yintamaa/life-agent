import { useLayoutEffect, useRef } from "react";
import { locale, tr, useLanguage } from "@life-agent/language";
import { mountPairPanel } from "../../../pkg/pairpanel/panel.js";
import markup from "../../../pkg/pairpanel/panel.html?raw";
import styles from "../../../pkg/pairpanel/panel.css?raw";

export function PairingSettings({ href, node, replace, downloads, ios }: {
  href: string; node: boolean; replace: (href: string) => void; downloads: string; ios: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const panel = useRef<ReturnType<typeof mountPairPanel>>();
  const { language } = useLanguage();
  const navigate = useRef(replace);
  navigate.current = replace;
  useLayoutEffect(() => {
    const element = host.current!;
    const root = element.shadowRoot ?? element.attachShadow({ mode: "open" });
    // Only static, bundled markup and styles. Device and invitation values
    // are bound separately by the same renderer used by standalone nodes.
    root.innerHTML = `<style>${styles}</style>${markup}`;
    const nodeHref = href + "&node=1";
    const view = mountPairPanel(root, {
      api: "/api/pairing", nodeApi: "/api/this-node", node, hostHref: href, nodeHref, language: locale(),
      navigate(next) { if (next !== node) navigate.current(next ? nodeHref : href); },
    });
    panel.current = view;
    element.closest(".settings-page")?.scrollTo(0, 0);
    const title = root.querySelector("h1")!;
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
    return () => {
      panel.current = undefined;
      view.dispose();
      root.replaceChildren();
    };
  }, [href, node]);
  useLayoutEffect(() => { panel.current?.setLanguage(language === "en"); }, [language]);
  return <div className="pairing-settings" ref={host}>
    <a slot="downloads" href={downloads} target="_blank" rel="noopener noreferrer">{tr("下载 Android App ↗")}</a>
    <a slot="downloads" href={ios} target="_blank" rel="noopener noreferrer">{tr("iOS 构建指南 ↗")}</a>
  </div>;
}
