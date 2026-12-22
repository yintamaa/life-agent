import { memo, type ComponentProps } from "react";
import { createPortal } from "react-dom";
import { Md as Markdown } from "../packages/richtext";
import { Gallery, useGallery } from "../packages/gallery";
import { parseOutsideKey } from "./agents";

type Props = ComponentProps<typeof Markdown> & { session?: string; seq?: number };

export const Md = memo(function Md({ session, seq = 0, ...props }: Props) {
  if (!props.text.includes("![") && !(session && props.text.includes("]("))) return <Markdown {...props}/>;
  return <Illustrated key={session} {...props} session={session} seq={seq}/>;
});

function Illustrated({ session, seq, ...props }: Props) {
  const { gallery, show, close } = useGallery();
  const imageURL = session ? (ref: string) => {
    const enc = encodeURIComponent;
    const ext = parseOutsideKey(session);
    const route = ext ? "outside/" + enc(ext.node) + "/" + enc(ext.id) : "tasks/" + enc(session);
    return "/api/" + route + "/events/" + seq + "/image?ref=" + enc(ref);
  } : undefined;
  return <>
    <Markdown {...props} imageURL={imageURL} openImages={show}/>
    {gallery && createPortal(<Gallery {...gallery} close={close}/>, document.body)}
  </>;
}
