import React, { useEffect, useMemo, useState } from 'react';
import { Wine, X, RefreshCw } from 'lucide-react';

interface Props {
  username: string;
  onClose: () => void;
}

const MASCOT_IMG_URL = `${import.meta.env.BASE_URL}welcome-mascot.png`;

const GREETING_TEMPLATES: ((name: string) => string)[] = [
  (n) =>
    `Ciao ${n}! Ho già stappato il vino buono per festeggiare... o per consolarci, caro ludopatico!`,
  (n) =>
    `Bentornato ${n}! Un calice di rosso, due quote e via a sognare la cassa, vecchio ludopatico!`,
  (n) =>
    `Oh ${n}, eccoti finalmente! Prima di sparare una multipla da 12 partite respira... ludopatico!`,
  (n) =>
    `Salute ${n}! Il sommelier consiglia: tanta calma, calice in alto e giocate ragionate, ludopatico!`,
  (n) =>
    `Bella ${n}! Oggi il modello Poisson è caldo come un Barolo d'annata... occhio al budget, ludopatico!`,
  (n) =>
    `Ehilà ${n}! Brindiamo alla prossima Value Bet presa in chiusura, grande ludopatico!`,
  (n) =>
    `Benvenuto ${n}! Ho degustato le quote di oggi: retrogusto di rimonta al 90°, vero ludopatico!`,
  (n) =>
    `Ci siamo ${n}! Calice pronto, schedina alla mano e zero gufate... in bocca al lupo, ludopatico!`,
];

function renderWithHighlight(text: string): React.ReactNode {
  const idx = text.toLowerCase().lastIndexOf('ludopatico');
  if (idx === -1) return text;
  const before = text.slice(0, idx);
  const word = text.slice(idx);
  return (
    <>
      {before}
      <span className="font-black text-rose-700 underline decoration-amber-400 decoration-2 underline-offset-2">
        {word}
      </span>
    </>
  );
}

export const WelcomeMascotOverlay: React.FC<Props> = ({ username, onClose }) => {
  const [quoteIdx, setQuoteIdx] = useState<number>(() =>
    Math.floor(Math.random() * GREETING_TEMPLATES.length)
  );
  const [visibleChars, setVisibleChars] = useState<number>(0);
  const [closing, setClosing] = useState<boolean>(false);

  const fullText = useMemo(
    () => GREETING_TEMPLATES[quoteIdx % GREETING_TEMPLATES.length](username),
    [quoteIdx, username]
  );

  const triggerClose = () => {
    if (closing) return;
    setClosing(true);
    window.setTimeout(() => {
      onClose();
    }, 300);
  };

  // Effetto macchina da scrivere stile fumetto
  useEffect(() => {
    setVisibleChars(0);
    const interval = window.setInterval(() => {
      setVisibleChars((prev) => {
        if (prev >= fullText.length) {
          window.clearInterval(interval);
          return prev;
        }
        return prev + 2;
      });
    }, 24);
    return () => window.clearInterval(interval);
  }, [fullText]);

  // Chiusura automatica dolce dopo 12 secondi dall'ultima frase
  useEffect(() => {
    const timer = window.setTimeout(() => {
      triggerClose();
    }, 12000);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quoteIdx]);

  const handleNextPhrase = (e: React.MouseEvent) => {
    e.stopPropagation();
    setQuoteIdx((prev) => (prev + 1) % GREETING_TEMPLATES.length);
  };

  const shownText = fullText.slice(0, visibleChars);

  return (
    <div
      onClick={triggerClose}
      className={`fixed inset-0 z-50 flex items-end sm:items-center justify-center p-4 bg-slate-950/65 backdrop-blur-[3px] transition-opacity duration-300 ${
        closing ? 'opacity-0' : 'opacity-100'
      }`}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className={`relative max-w-md w-full flex flex-col items-center ${
          closing ? 'animate-mascot-out' : 'animate-mascot-in'
        }`}
      >
        {/* Nuvoletta fumetto */}
        <div
          className="animate-comic-bubble relative w-full rounded-3xl border-[3px] px-5 py-4 mb-3"
          style={{
            backgroundColor: '#ffffff',
            borderColor: '#0f172a',
            color: '#0f172a',
            boxShadow: '6px 6px 0px #0f172a',
          }}
        >
          <div className="flex items-center justify-between gap-2 mb-1.5">
            <span
              className="inline-flex items-center gap-1.5 text-[10px] font-black uppercase tracking-wider px-2.5 py-0.5 rounded-full"
              style={{ backgroundColor: '#fef3c7', color: '#92400e', border: '1px solid #f59e0b' }}
            >
              <Wine className="w-3 h-3" />
              Il Sommelier di Calcio Lab
            </span>
            <button
              type="button"
              onClick={triggerClose}
              title="Chiudi"
              className="p-1 rounded-full hover:bg-slate-200 transition"
              style={{ color: '#475569' }}
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          <p className="text-sm sm:text-base font-bold leading-snug min-h-[3.2rem]" style={{ color: '#0f172a' }}>
            {renderWithHighlight(shownText)}
            {visibleChars < fullText.length && (
              <span className="inline-block w-1.5 h-4 ml-0.5 align-middle bg-rose-600 animate-pulse" />
            )}
          </p>

          <div className="mt-3 flex items-center justify-between gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={handleNextPhrase}
              className="inline-flex items-center gap-1.5 text-[11px] font-bold px-2.5 py-1 rounded-lg transition hover:opacity-85"
              style={{ backgroundColor: '#f1f5f9', color: '#334155' }}
            >
              <RefreshCw className="w-3 h-3" />
              Altra frase
            </button>
            <button
              type="button"
              onClick={triggerClose}
              className="text-xs font-extrabold px-3.5 py-1.5 rounded-xl transition hover:opacity-90"
              style={{ backgroundColor: '#059669', color: '#ffffff' }}
            >
              Andiamo! 🍷
            </button>
          </div>

          {/* Coda triangolare del fumetto puntata verso il personaggio */}
          <div
            className="absolute -bottom-3.5 left-1/2 -translate-x-1/2 w-6 h-6 rotate-45"
            style={{
              backgroundColor: '#ffffff',
              borderRight: '3px solid #0f172a',
              borderBottom: '3px solid #0f172a',
            }}
          />
        </div>

        {/* Caricatura animata */}
        <button
          type="button"
          onClick={handleNextPhrase}
          title="Clicca per un altro brindisi!"
          className="relative group focus:outline-none cursor-pointer"
        >
          <img
            src={MASCOT_IMG_URL}
            alt="Caricatura di benvenuto"
            className="animate-mascot-wobble w-52 sm:w-60 h-auto select-none pointer-events-none"
            style={{
              filter: 'drop-shadow(0 16px 24px rgba(0, 0, 0, 0.55))',
            }}
          />
        </button>
      </div>
    </div>
  );
};
