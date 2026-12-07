import { useEffect, useRef, useState } from 'react';
import { LANGUAGES } from '../types/procurement';
import type { CallState, LanguageOption, VoiceSettings } from '../types/procurement';

interface VoiceStageProps {
  callState: CallState;
  isMuted: boolean;
  isSpeakingAudio: boolean;
  language: LanguageOption;
  toastMessage: string | null;
  voiceSettings: VoiceSettings;
  audioDevices: MediaDeviceInfo[];
  orbRef: React.RefObject<HTMLDivElement | null>;
  orbGlowRef: React.RefObject<HTMLDivElement | null>;
  onToggleCall: () => void;
  onToggleMute: () => void;
  onBargeInInterrupt: () => void;
  onSelectLanguage: (lang: LanguageOption) => void;
  onUpdateVoiceSettings: (patch: Partial<VoiceSettings>) => void;
  onRefreshDevices: () => void;
  onOpenFullVoiceSettings: () => void;
}

export function VoiceStage({
  callState,
  isMuted,
  isSpeakingAudio,
  language,
  toastMessage,
  voiceSettings,
  audioDevices,
  orbRef,
  orbGlowRef,
  onToggleCall,
  onToggleMute,
  onBargeInInterrupt,
  onSelectLanguage,
  onUpdateVoiceSettings,
  onRefreshDevices,
  onOpenFullVoiceSettings,
}: VoiceStageProps) {
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const langRef = useRef<HTMLDivElement>(null);
  const audioRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (langRef.current && !langRef.current.contains(e.target as Node)) {
        setLangMenuOpen(false);
      }
      if (audioRef.current && !audioRef.current.contains(e.target as Node)) {
        setAudioMenuOpen(false);
      }
    };
    if (langMenuOpen || audioMenuOpen) {
      document.addEventListener('mousedown', handleOutside);
    }
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [langMenuOpen, audioMenuOpen]);

  const isLiveConnected =
    callState === 'live_listening' || callState === 'live_speaking' || callState === 'connecting';
  const isOrbBreathing =
    callState === 'started_sample' ||
    callState === 'live_listening' ||
    callState === 'live_speaking' ||
    callState === 'thinking';

  const callIcon =
    callState === 'paused'
      ? 'call_end'
      : isLiveConnected
      ? 'call_end'
      : 'call';

  const callAriaLabel = isLiveConnected
    ? 'End live voice call'
    : 'Start live Gemini voice call';

  return (
    <section
      aria-label="Voice Assistant Stage"
      className="lg:col-span-7 voice-stage-bg flex flex-col items-center justify-between py-5 sm:py-8 px-4 sm:px-6 min-h-[380px] sm:min-h-[480px] lg:min-h-0 lg:h-[calc(100dvh-3.5rem)] relative select-none"
    >
      {/* Top Floating Toast Slot (hidden unless triggered) */}
      <div className="w-full flex justify-center min-h-[32px]">
        {toastMessage && (
          <div
            role="status"
            aria-live="polite"
            className="animate-toast-enter max-w-md rounded-full bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant px-4 py-1.5 shadow-sm text-center"
          >
            <span className="font-label text-label-sm text-light-on-surface dark:text-dark-on-surface">
              {toastMessage}
            </span>
          </div>
        )}
      </div>

      {/* Centered 3D Acoustic Voice Orb & Call Button */}
      <div className="relative flex flex-col items-center justify-center my-6">
        <div className="relative flex items-center justify-center">
          {/* Subtle acoustic ring only during active real-time streaming */}
          {(callState === 'live_listening' || callState === 'live_speaking') && (
            <div
              aria-hidden="true"
              className="voice-orb-ring absolute inset-0 rounded-full border border-[#2563EB]/45 pointer-events-none"
            />
          )}

          <div
            ref={orbRef}
            className={`w-52 h-52 sm:w-72 sm:h-72 rounded-full voice-orb relative overflow-hidden transition-transform duration-150 ease-out ${
              isOrbBreathing && !isLiveConnected ? 'voice-orb-active' : ''
            }`}
          >
            {/* Dynamic cerulean blue glow overlay modulated by live mic / playback RMS */}
            <div
              ref={orbGlowRef}
              aria-hidden="true"
              className="voice-orb-glow-layer absolute inset-0 rounded-full opacity-0 pointer-events-none transition-opacity duration-100"
            />
          </div>
        </div>

        <button
          type="button"
          onClick={onToggleCall}
          aria-label={callAriaLabel}
          title={
            isLiveConnected
              ? 'End live voice session'
              : 'Click to connect live microphone with RestroMart AI'
          }
          className={`-mt-6 inline-flex items-center justify-center w-12 h-12 rounded-full ring-4 ring-light-surface dark:ring-dark-surface hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-light-primary transition-all duration-120 ease-out cursor-pointer z-10 ${
            isLiveConnected
              ? 'bg-light-error text-light-on-error'
              : 'bg-light-primary dark:bg-dark-primary text-light-on-primary dark:text-dark-on-primary'
          }`}
        >
          <span
            className={`material-symbols-outlined material-symbols-filled text-[18px] ${
              callState === 'connecting' ? 'animate-spin' : ''
            }`}
          >
            {callState === 'connecting' ? 'progress_activity' : callIcon}
          </span>
        </button>

        {isSpeakingAudio && (
          <button
            type="button"
            onClick={onBargeInInterrupt}
            className="mt-3 inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant text-light-on-surface dark:text-dark-on-surface font-label text-label-sm shadow-xs hover:bg-light-surface-container dark:hover:bg-dark-surface-container cursor-pointer"
          >
            <span className="material-symbols-outlined text-[14px] text-accent">pan_tool</span>
            <span>Interrupt (barge-in)</span>
          </button>
        )}
      </div>

      {/* Bottom Floating Voice Dock */}
      <div className="relative z-20">
        <div className="inline-flex items-center gap-2 sm:gap-4 rounded-full bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant px-4 py-2 shadow-sm">
          {/* Quick Audio Input Settings Popover */}
          <div className="relative" ref={audioRef}>
            <button
              type="button"
              aria-label="Audio input settings"
              aria-expanded={audioMenuOpen}
              onClick={() => {
                if (!audioMenuOpen) onRefreshDevices();
                setAudioMenuOpen((v) => !v);
                setLangMenuOpen(false);
              }}
              className="inline-flex items-center justify-center p-1 rounded-full text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors duration-120 ease-out cursor-pointer focus-visible:outline-2 focus-visible:outline-accent"
            >
              <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
                settings
              </span>
            </button>

            {audioMenuOpen && (
              <div className="absolute bottom-12 left-0 w-64 rounded-md bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant shadow-sm p-3 z-30">
                <div className="flex items-center justify-between mb-2">
                  <span className="font-title text-label-sm text-light-on-surface dark:text-dark-on-surface">
                    Kitchen Audio Input
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setAudioMenuOpen(false);
                      onOpenFullVoiceSettings();
                    }}
                    className="font-label text-[11px] text-accent dark:text-dark-primary hover:underline cursor-pointer"
                  >
                    All settings
                  </button>
                </div>

                <label className="block mb-2.5">
                  <span className="sr-only">Microphone device</span>
                  <select
                    value={voiceSettings.inputDeviceId}
                    onChange={(e) => onUpdateVoiceSettings({ inputDeviceId: e.target.value })}
                    className="w-full rounded-[6px] border border-light-outline-variant dark:border-dark-outline-variant bg-light-surface dark:bg-dark-surface px-2 py-1.5 font-body text-[12px] text-light-on-surface dark:text-dark-on-surface"
                  >
                    <option value="">Default Kitchen Mic</option>
                    {audioDevices.map((d, i) => (
                      <option key={d.deviceId || i} value={d.deviceId}>
                        {d.label || `Microphone ${i + 1}`}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="flex items-center justify-between gap-2 py-1 cursor-pointer">
                  <span className="font-body text-[12px] text-light-on-surface dark:text-dark-on-surface">
                    Instant barge-in (VAD)
                  </span>
                  <input
                    type="checkbox"
                    checked={voiceSettings.bargeInEnabled}
                    onChange={(e) => onUpdateVoiceSettings({ bargeInEnabled: e.target.checked })}
                    className="rounded border-light-outline-variant text-accent focus:ring-accent"
                  />
                </label>

                <label className="flex items-center justify-between gap-2 py-1 cursor-pointer">
                  <span className="font-body text-[12px] text-light-on-surface dark:text-dark-on-surface">
                    Noise suppression
                  </span>
                  <input
                    type="checkbox"
                    checked={voiceSettings.noiseSuppression}
                    onChange={(e) => onUpdateVoiceSettings({ noiseSuppression: e.target.checked })}
                    className="rounded border-light-outline-variant text-accent focus:ring-accent"
                  />
                </label>

                <label className="flex items-center justify-between gap-2 py-1 cursor-pointer">
                  <span className="font-body text-[12px] text-light-on-surface dark:text-dark-on-surface">
                    Auto-speak text replies
                  </span>
                  <input
                    type="checkbox"
                    checked={voiceSettings.autoSpeakReplies}
                    onChange={(e) => onUpdateVoiceSettings({ autoSpeakReplies: e.target.checked })}
                    className="rounded border-light-outline-variant text-accent focus:ring-accent"
                  />
                </label>
              </div>
            )}
          </div>

          {/* Mute Toggle */}
          <button
            type="button"
            onClick={onToggleMute}
            aria-pressed={isMuted}
            className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-full transition-colors duration-120 ease-out cursor-pointer focus-visible:outline-2 focus-visible:outline-accent ${
              isMuted
                ? 'text-light-error dark:text-dark-error bg-light-error-container/50 dark:bg-dark-error-container/40'
                : 'text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container'
            }`}
          >
            <span className="material-symbols-outlined text-[16px]" aria-hidden="true">
              {isMuted ? 'mic_off' : 'mic'}
            </span>
            <span className="font-label text-label-lg whitespace-nowrap">
              {isMuted ? 'Unmute' : 'Mute'}
            </span>
          </button>

          <span
            className="h-4 w-px bg-light-outline-variant dark:bg-dark-outline-variant"
            aria-hidden="true"
          />

          {/* Multilingual Selector */}
          <div className="relative" ref={langRef}>
            <button
              type="button"
              onClick={() => {
                setLangMenuOpen((v) => !v);
                setAudioMenuOpen(false);
              }}
              aria-expanded={langMenuOpen}
              aria-haspopup="listbox"
              className="inline-flex items-center gap-1.5 px-1.5 py-1 rounded-full text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container transition-colors duration-120 ease-out cursor-pointer focus-visible:outline-2 focus-visible:outline-accent"
            >
              <span
                className="material-symbols-outlined text-[16px] text-accent dark:text-dark-primary"
                aria-hidden="true"
              >
                translate
              </span>
              <span className="font-label text-label-lg whitespace-nowrap max-w-[140px] truncate">
                {language.label}
              </span>
            </button>

            {langMenuOpen && (
              <div
                role="listbox"
                aria-label="Select voice and caption language"
                className="absolute bottom-12 right-0 w-48 max-h-64 overflow-y-auto thin-scroll rounded-md bg-light-surface-container-lowest dark:bg-dark-surface-container-low border border-light-outline-variant dark:border-dark-outline-variant shadow-sm py-1 z-30"
              >
                {LANGUAGES.map((opt) => {
                  const selected = opt.id === language.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => {
                        onSelectLanguage(opt);
                        setLangMenuOpen(false);
                      }}
                      className={`w-full text-left px-4 py-1.5 font-body text-body-sm transition-colors cursor-pointer flex items-center justify-between gap-2 ${
                        selected
                          ? 'bg-light-surface-container dark:bg-dark-surface-container text-light-on-surface dark:text-dark-on-surface font-medium'
                          : 'text-light-on-surface dark:text-dark-on-surface hover:bg-light-surface-container dark:hover:bg-dark-surface-container'
                      }`}
                    >
                      <span>{opt.label}</span>
                      {selected && (
                        <span className="material-symbols-outlined text-[14px] text-accent dark:text-dark-primary">
                          check
                        </span>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </section>
  );
}
