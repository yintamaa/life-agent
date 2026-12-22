import { createContext, useContext, useImperativeHandle, useRef, type ReactNode, type Ref } from "react";
import { Activity, QrCode, X } from "lucide-react";
import "./desk.css";

export {
  buildDecisionQueue,
  clearHomeReturn,
  externalActionHint,
  firstErrorLine,
  inspectApproval,
  markHomeRestored,
  readHomeReturn,
  resolveReturnTarget,
  saveHomeReturn,
  type ApprovalInput,
  type ApprovalInspection,
  type DecisionItem,
  type DecisionQueueInput,
  type ExternalNeedInput,
  type FailedTaskInput,
  type HomeReturnState,
  type HomeSection,
  type NoteNeedInput,
  type PlanTaskInput,
} from "./decisions";

// Only the host knows whether this browser can manage local devices.
export const PairingURL = createContext<string | undefined>(undefined);

export function PairingLink() {
  const href = useContext(PairingURL);
  if (!href) return null;
  return <a className="desk-pair" href={href} target="_blank" rel="noopener noreferrer"
    title="扫码或输入配对码连接手机、电脑（在新标签页打开）">
    <QrCode size={17} aria-hidden/>设备配对
  </a>;
}

export interface ActivityDrawerHandle {
  open: () => void;
  close: () => void;
}

export function ActivityDrawer({ label, drawerRef, children }: {
  label: string;
  drawerRef?: Ref<ActivityDrawerHandle>;
  children: (close: () => void) => ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const openDrawer = () => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : trigger.current;
    if (!ref.current?.open) ref.current?.showModal();
  };
  const closeDrawer = (restoreFocus = true) => {
    ref.current?.close();
    if (restoreFocus && !window.matchMedia?.("(pointer: coarse)").matches) {
      const target = opener.current?.isConnected ? opener.current : trigger.current;
      requestAnimationFrame(() => target?.focus({ preventScroll: true }));
    }
  };
  useImperativeHandle(drawerRef, () => ({
    open: openDrawer,
    close: () => closeDrawer(false),
  }));
  return <>
    <button ref={trigger} className="desk-trigger" aria-haspopup="dialog" onClick={openDrawer}>
      <Activity size={16}/>{label}
    </button>
    <dialog className="desk-drawer" ref={ref} aria-label="运行概览"
      onCancel={e => {
        e.preventDefault();
        closeDrawer(true);
      }}
      onClick={e => {
        if (e.target === e.currentTarget && e.clientX < e.currentTarget.getBoundingClientRect().left)
          closeDrawer(true);
      }}>
      <header>运行概览<button aria-label="关闭概览" onClick={() => closeDrawer(true)}><X size={18}/></button></header>
      {children(() => closeDrawer(false))}
    </dialog>
  </>;
}

export function Overview({ title, meta, children, mascot }: {
  title: string; meta: ReactNode; children: ReactNode; mascot: ReactNode;
}) {
  return <section className="desk-landscape">
    <div><div className="desk-meta">{meta}</div><h1>{title}</h1>{children}</div>
    <div className="desk-art" aria-hidden="true">
      <svg viewBox="0 0 420 160" preserveAspectRatio="xMaxYMax meet">
        <circle cx="298" cy="67" r="42" fill="#efac63"/>
        <path d="M130 73h62m-45-7h27m137-32h61m-40-6h18" stroke="#fff9e8" strokeWidth="5" strokeLinecap="round"/>
        <path fill="#e6bb88" d="M0 158L132 97l47 9 67-31 80 28 94-53v110H0Z"/>
        <path fill="#abaf83" d="M18 160q114-87 227-46t175-8v54Z"/>
        <path fill="#708770" d="M130 160q86-47 172-44t118-35v79Z"/>
        <path fill="#475f50" d="M110 160q115-45 203-26t107-8v34Z"/>
        {[ [132,125,0.55],[155,115,.8],[176,128,.5],[351,105,.7],[376,78,1.1],[402,63,1.4] ].map(([x,y,k]) =>
          <path key={x} transform={`translate(${x} ${y}) scale(${k})`} fill="#405b4b" d="M0 0l-9 21h5l-11 18h6l-10 18h17v12h4V57h17L9 39h6L4 21h5Z"/>)}
        <path d="M192 51q6 0 9 5 3-6 9-7m6-10q4 0 6 4 2-4 6-5" fill="none" stroke="#805942" strokeWidth="2" strokeLinecap="round"/>
      </svg>
      {mascot}
    </div>
  </section>;
}
