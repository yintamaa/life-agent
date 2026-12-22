import { tr } from "@life-agent/language/locale";
import { useEffect, useRef, useState } from "react";
import { Mic, Square } from "lucide-react";
import "./voice.css";

type SpeechSession = {
  lang: string;
  start(): void;
  stop(): void;
  abort(): void;
  onresult: (event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
  onerror: () => void;
  onend: () => void;
};

export function VoiceDraft({ append, error }: { append: (text: string) => void; error: (message: string) => void }) {
  const browser = globalThis as typeof globalThis & { SpeechRecognition?: new () => SpeechSession; webkitSpeechRecognition?: new () => SpeechSession };
  const Engine = browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
  const current = useRef<SpeechSession>();
  const latest = useRef(append);
  latest.current = append;
  const [recording, setRecording] = useState(false);
  useEffect(() => () => {
    const session = current.current;
    current.current = undefined;
    session?.abort();
  }, []);
  if (!Engine) return null;
  const toggle = () => {
    if (current.current) { current.current.stop(); return; }
    if (!confirm(tr("浏览器可能把音频发给语音识别服务。仅转写到草稿，不自动发送。开始中文听写？"))) return;
    const session = new Engine();
    session.lang = "zh-CN";
    current.current = session;
    session.onresult = event => {
      const phrase = event.results[0]?.[0]?.transcript.trim();
      if (current.current === session && phrase) latest.current(phrase);
    };
    session.onend = () => {
      if (current.current === session) { current.current = undefined; setRecording(false); }
    };
    session.onerror = () => {
      if (current.current === session) error(tr("听写失败，请检查麦克风权限或使用系统听写。"));
      session.onend();
    };
    try { setRecording(true); session.start(); } catch { session.onerror(); }
  };
  return <button className="voice-draft" title={recording ? tr("结束听写") : tr("听写")} aria-label={recording ? tr("结束听写") : tr("听写")} type="button" onClick={toggle} aria-pressed={recording}>
    {recording ? <Square size={17}/> : <Mic size={17}/>}
  </button>;
}
