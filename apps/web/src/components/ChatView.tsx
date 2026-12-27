import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Loader2,
  Mic,
  MicOff,
  RotateCcw,
  Send,
  Sparkles,
  Volume2,
  VolumeX,
  XCircle,
} from 'lucide-react';
import type { ChatMessageItem, OrderDetail, OrderPreview, ToolTraceItem } from '../types';
import { OrderStatusStepper } from './OrdersView';

const EXAMPLE_PROMPTS = [
  'Order something spicy under ₹300 that arrives in 35 minutes',
  'Show me top-rated veg dishes near me',
  'Kuch teekha order karo, ₹300 ke andar',
];

/** Genie writes **bold** and "* " bullets; nothing else needs formatting. */
const withBullets = (text: string) => text.replace(/^\s*[*-]\s+/gm, '• ');
const formatReply = (text: string) =>
  withBullets(text)
    .split(/\*\*(.+?)\*\*/g)
    .map((part, i) => (i % 2 === 1 ? <strong key={i}>{part}</strong> : part));

const ToolTraceRow: React.FC<{ item: ToolTraceItem }> = ({ item }) => {
  const [open, setOpen] = useState(false);

  return (
    <div className="tool-trace-row">
      <button
        type="button"
        className="tool-trace-header"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          {item.status === 'running' && <Loader2 size={14} className="spin" />}
          {item.status === 'success' && (
            <CheckCircle2 size={14} style={{ color: 'var(--color-success)' }} />
          )}
          {item.status === 'error' && (
            <XCircle size={14} style={{ color: 'var(--color-danger)' }} />
          )}
          <span style={{ fontWeight: 500 }}>{item.label}</span>
          <span className="text-caption" style={{ color: 'var(--color-text-muted)' }}>
            ({item.name})
          </span>
        </span>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {open && (
        <pre
          style={{
            margin: '8px 0 0 0',
            padding: 8,
            borderRadius: 6,
            backgroundColor: 'var(--color-bg)',
            fontSize: 12,
            overflowX: 'auto',
            maxHeight: 200,
          }}
        >
          {JSON.stringify({ input: item.input, output: item.output, error: item.error }, null, 2)}
        </pre>
      )}
    </div>
  );
};

export const ChatView: React.FC<{
  messages: ChatMessageItem[];
  streaming: boolean;
  preview: OrderPreview | null;
  liveOrder: OrderDetail | null;
  onSendMessage: (text: string) => void;
  onResetChat: () => void;
  onConfirmOrder: (confirmationId: string) => void;
  onCancelPreview: () => void;
}> = ({
  messages,
  streaming,
  preview,
  liveOrder,
  onSendMessage,
  onResetChat,
  onConfirmOrder,
  onCancelPreview,
}) => {
  const [input, setInput] = useState('');
  const [voiceSpeak, setVoiceSpeak] = useState(false);
  const [listening, setListening] = useState(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const recognitionRef = useRef<{ stop: () => void } | null>(null);
  const lastSpokenIdRef = useRef<string | null>(null);

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [messages, preview, liveOrder?.order_id]);

  // Bonus: optional voice output for completed Genie replies
  useEffect(() => {
    if (!voiceSpeak || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const last = messages[messages.length - 1];
    if (last && last.role === 'assistant' && last.status === 'complete' && last.id !== lastSpokenIdRef.current) {
      lastSpokenIdRef.current = last.id;
      const utter = new SpeechSynthesisUtterance(last.content.replace(/\*/g, ''));
      utter.lang = 'en-IN';
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utter);
    }
  }, [messages, voiceSpeak]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = input.trim();
    if (!trimmed || streaming) return;
    setInput('');
    onSendMessage(trimmed);
  };

  const toggleVoiceInput = () => {
    if (listening) {
      recognitionRef.current?.stop();
      return;
    }
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ??
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;
    if (!SpeechRec) return;

    const rec = new SpeechRec() as {
      lang: string;
      interimResults: boolean;
      onresult: (ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onend: () => void;
      onerror: () => void;
      start: () => void;
      stop: () => void;
    };
    recognitionRef.current = rec;
    rec.lang = 'en-IN';
    rec.interimResults = false;
    setListening(true);
    rec.onresult = (ev) => {
      const transcript = ev.results[0]?.[0]?.transcript ?? '';
      if (transcript) setInput((prev) => (prev ? `${prev} ${transcript}` : transcript));
    };
    rec.onend = () => setListening(false);
    rec.onerror = () => setListening(false);
    rec.start();
  };

  const hasSpeechRec =
    typeof window !== 'undefined' &&
    Boolean(
      (window as unknown as { SpeechRecognition?: unknown; webkitSpeechRecognition?: unknown })
        .SpeechRecognition ??
        (window as unknown as { webkitSpeechRecognition?: unknown }).webkitSpeechRecognition
    );

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: '8px 16px',
          borderBottom: '1px solid var(--color-border)',
          backgroundColor: 'var(--color-surface)',
        }}
      >
        <span className="text-small" style={{ fontWeight: 600, display: 'flex', alignItems: 'center', gap: 6 }}>
          <Sparkles size={16} style={{ color: 'var(--color-primary)' }} />
          Genie Ordering Assistant
        </span>
        <div style={{ display: 'flex', gap: 6 }}>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ minHeight: 36, padding: '0 10px', fontSize: 12 }}
            onClick={() => setVoiceSpeak((v) => !v)}
            aria-label={voiceSpeak ? 'Mute voice responses' : 'Read Genie responses aloud'}
          >
            {voiceSpeak ? <Volume2 size={14} /> : <VolumeX size={14} />}
          </button>
          {messages.length > 0 && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ minHeight: 36, padding: '0 10px', fontSize: 12 }}
              onClick={onResetChat}
              disabled={streaming}
              aria-label="New conversation"
            >
              <RotateCcw size={14} /> Reset
            </button>
          )}
        </div>
      </div>

      <div
        ref={scrollRef}
        className="chat-scroll"
        aria-live="polite"
        aria-label="Chat messages"
      >
        {messages.length === 0 ? (
          <div
            style={{
              margin: 'auto',
              maxWidth: 520,
              textAlign: 'center',
              display: 'flex',
              flexDirection: 'column',
              gap: 14,
            }}
          >
            <h2 className="text-title">What are you craving today?</h2>
            <p className="text-small" style={{ color: 'var(--color-text-muted)', margin: 0 }}>
              Genie filters out unsafe allergens, checks your diet & budget, and always previews before ordering.
            </p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {EXAMPLE_PROMPTS.map((p) => (
                <button
                  key={p}
                  type="button"
                  className="btn btn-secondary"
                  style={{ justifyContent: 'flex-start', textAlign: 'left', height: 'auto', padding: '10px 14px' }}
                  onClick={() => onSendMessage(p)}
                >
                  “{p}”
                </button>
              ))}
            </div>
          </div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className={`chat-row ${m.role === 'user' ? 'chat-row-user' : 'chat-row-assistant'}`}
            >
              {m.role === 'assistant' && m.toolCalls && m.toolCalls.length > 0 && (
                <div className="tool-trace-list">
                  {m.toolCalls.map((tc) => (
                    <ToolTraceRow key={tc.id} item={tc} />
                  ))}
                </div>
              )}

              <div
                className={`chat-bubble ${
                  m.role === 'user' ? 'chat-bubble-user' : 'chat-bubble-assistant'
                }`}
              >
                {(m.content && (m.role === 'assistant' ? formatReply(m.content) : m.content)) || (m.status === 'streaming' ? 'Thinking...' : '')}
              </div>
            </div>
          ))
        )}

        {liveOrder && (
          <div className="card" style={{ maxWidth: 520, display: 'flex', flexDirection: 'column', gap: 10 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontWeight: 700 }}>
              <span>Live order • {liveOrder.restaurant_name}</span>
              <span className="tabular-nums">₹{liveOrder.total_inr}</span>
            </div>
            <OrderStatusStepper order={liveOrder} />
          </div>
        )}

        {preview && !streaming && (
          <div className="card" style={{ maxWidth: 460, borderColor: 'var(--color-primary)', borderWidth: 2 }}>
            <div style={{ fontWeight: 700, marginBottom: 4 }}>
              {preview.stage === 2 ? 'High-Value Second Confirmation (> ₹2,000)' : 'Ready to place your order?'}
            </div>
            <div className="text-small tabular-nums" style={{ color: 'var(--color-text-muted)', marginBottom: 10 }}>
              Total: ₹{preview.total_inr} {preview.eta_minutes ? `• ETA ~${preview.eta_minutes} min` : ''}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => onConfirmOrder(preview.confirmation_id)}
              >
                Confirm & Place Order
              </button>
              <button type="button" className="btn btn-secondary" onClick={onCancelPreview}>
                Change
              </button>
            </div>
          </div>
        )}
      </div>

      <form className="chat-input-bar" onSubmit={handleSubmit}>
        <label htmlFor="chat-message-input" className="sr-only" style={{ position: 'absolute', left: -9999 }}>
          Ask Genie to search or order food
        </label>
        <input
          id="chat-message-input"
          type="text"
          className="input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Ask Genie… e.g. 'Spicy veg under ₹300' or 'Make it two'"
          disabled={streaming}
        />
        {hasSpeechRec && (
          <button
            type="button"
            className="btn btn-secondary btn-icon"
            onClick={toggleVoiceInput}
            disabled={streaming}
            aria-label={listening ? 'Stop voice input' : 'Voice input'}
          >
            {listening ? <MicOff size={18} /> : <Mic size={18} />}
          </button>
        )}
        <button
          type="submit"
          className="btn btn-primary btn-icon"
          disabled={streaming || !input.trim()}
          aria-label="Send message"
        >
          <Send size={18} />
        </button>
      </form>
    </div>
  );
};
