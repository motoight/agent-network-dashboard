'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

type Recognition = {
  lang: string; continuous: boolean; interimResults: boolean;
  start(): void; abort(): void; stop(): void;
  onresult?: (event: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void;
  onerror?: (event: { error: string }) => void;
  onend?: () => void;
};
type VoiceWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

// Mounted only while a call is open. No automatic microphone start, restart or submission.
export function useCallSpeech() {
  const win = window as VoiceWindow;
  const Engine = win.SpeechRecognition || win.webkitSpeechRecognition;
  const active = useRef<Recognition | null>(null);
  const playback = useRef<SpeechSynthesisUtterance | null>(null);
  const [listening, setListening] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [interim, setInterim] = useState('');
  const [issue, setIssue] = useState('');
  const [voice, setVoice] = useState<SpeechSynthesisVoice>();
  const [audio, setAudio] = useState(false);
  const language = navigator.language || 'zh-CN';

  const quiet = useCallback(() => {
    if (playback.current) {
      playback.current = null;
      window.speechSynthesis.cancel();
      setSpeaking(false);
    }
  }, []);
  const cancel = useCallback(() => {
    const recording = active.current;
    active.current = null;
    recording?.abort();
    setInterim('');
    setListening(false);
    quiet();
  }, [quiet]);
  useEffect(() => {
    const synth = window.speechSynthesis;
    const refresh = () => setVoice(synth?.getVoices().find(v => v.localService &&
      v.lang.toLowerCase().split(/[-_]/)[0] === language.toLowerCase().split('-')[0]));
    refresh();
    const hidden = () => { if (document.hidden) cancel(); };
    synth?.addEventListener('voiceschanged', refresh);
    document.addEventListener('visibilitychange', hidden);
    window.addEventListener('pagehide', cancel);
    return () => {
      synth?.removeEventListener('voiceschanged', refresh);
      document.removeEventListener('visibilitychange', hidden);
      window.removeEventListener('pagehide', cancel);
      cancel();
    };
  }, [cancel, language]);

  function listen(append: (text: string) => void) {
    if (active.current) { active.current.stop(); return; }
    if (!Engine || document.hidden) return;
    quiet();
    setIssue('');
    try {
      const rec = active.current = new Engine();
      rec.lang = language;
      rec.continuous = false;
      rec.interimResults = true;
      rec.onresult = event => {
        if (active.current !== rec || document.hidden) return;
        const parts = Array.from(event.results);
        const text = parts.map(r => r[0].transcript).join('').trim();
        if (!parts.length || !parts.every(r => r.isFinal)) { setInterim(text); return; }
        cancel();
        if (text) append(text);
      };
      rec.onend = () => {
        if (active.current === rec) { active.current = null; setListening(false); setInterim(''); }
      };
      rec.onerror = e => {
        if (active.current !== rec) return;
        cancel();
        setIssue(e.error);
      };
      setListening(true);
      rec.start();
    } catch { cancel(); setIssue('unavailable'); }
  }

  function play(summary: string) {
    if (!voice || active.current || document.hidden || !summary) return;
    quiet();
    const utterance = new SpeechSynthesisUtterance(summary);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    const finish = () => {
      if (playback.current === utterance) { playback.current = null; setSpeaking(false); }
    };
    utterance.onend = finish;
    utterance.onerror = () => { if (playback.current === utterance) setIssue('playback'); finish(); };
    playback.current = utterance;
    setSpeaking(true);
    window.speechSynthesis.speak(utterance);
  }
  return { supported: !!Engine && window.isSecureContext, audio, voice, listening, speaking, interim, issue,
    listen, play, quiet, toggle: () => { quiet(); setAudio(!audio); } };
}
