import React, { useEffect, useRef, useState } from 'react';
import {
  Cast,
  Heart,
  Laptop,
  ListMusic,
  ListPlus,
  Loader2,
  Music2,
  Pause,
  Play,
  RefreshCw,
  Repeat,
  Repeat1,
  Shuffle,
  SkipBack,
  SkipForward,
  Smartphone,
  Speaker,
  Tablet,
  Volume1,
  Volume2,
  VolumeX,
} from 'lucide-react';
import {
  formatArtists,
  formatDuration,
  getDeviceKind,
  getDeviceLabel,
  type SpotifyDevice,
  type SpotifyPlaybackState,
  type SpotifyTrack,
} from '../../lib/spotify';

export function DeviceIcon({
  device,
  className = 'h-4 w-4',
}: {
  device: Pick<SpotifyDevice, 'type' | 'name'>;
  className?: string;
}) {
  const kind = getDeviceKind(device);
  if (kind === 'alexa' || kind === 'speaker') return <Speaker className={className} />;
  if (kind === 'computer') return <Laptop className={className} />;
  if (kind === 'phone') return <Smartphone className={className} />;
  if (kind === 'tablet') return <Tablet className={className} />;
  if (kind === 'tv') return <Cast className={className} />;
  return <Speaker className={className} />;
}

interface PlayerDeckProps {
  playback: SpotifyPlaybackState | null;
  isLiked: boolean;
  devices: SpotifyDevice[];
  selectedDeviceId: string;
  loadingDevices: boolean;
  busyAction: string | null;
  onTogglePlay: () => void;
  onNext: () => void;
  onPrevious: () => void;
  onSeek: (positionMs: number) => void;
  onVolume: (volumePercent: number) => void;
  onToggleShuffle: () => void;
  onCycleRepeat: () => void;
  onToggleLike: (track: SpotifyTrack, nextSaved: boolean) => void;
  onAddToPlaylist?: (track: SpotifyTrack) => void;
  onTransferDevice: (deviceId: string, startPlay: boolean) => void;
  onRefreshDevices: () => void;
  onOpenQueue: () => void;
  onOpenDevices: () => void;
  onOpenAlbum?: (albumId: string) => void;
  onOpenArtist?: (artistId: string) => void;
  compactHeader?: React.ReactNode;
}

export const PlayerDeck = React.memo(function PlayerDeck({
  playback,
  isLiked,
  devices,
  selectedDeviceId,
  loadingDevices,
  busyAction,
  onTogglePlay,
  onNext,
  onPrevious,
  onSeek,
  onVolume,
  onToggleShuffle,
  onCycleRepeat,
  onToggleLike,
  onAddToPlaylist,
  onTransferDevice,
  onRefreshDevices,
  onOpenQueue,
  onOpenDevices,
  onOpenAlbum,
  onOpenArtist,
  compactHeader,
}: PlayerDeckProps) {
  const track = playback?.item ?? null;
  const durationMs = track?.durationMs || playback?.episodeDurationMs || 0;
  const coverUrl = track?.album?.imageLarge || track?.album?.imageSmall || playback?.episodeImage || '';
  const isPlaying = Boolean(playback?.isPlaying);
  const title = track?.name || playback?.episodeTitle || 'Nothing Playing';
  const subtitle = track
    ? formatArtists(track.artists)
    : playback?.episodeShow || 'Pick a song or playlist to start listening';

  const [displayMs, setDisplayMs] = useState(playback?.progressMs || 0);
  const [draggingMs, setDraggingMs] = useState<number | null>(null);
  const [draftVolume, setDraftVolume] = useState<number | null>(null);
  const lastMutedVolRef = useRef<number>(60);

  // Sync progress whenever backend snapshot updates
  useEffect(() => {
    setDisplayMs(playback?.progressMs || 0);
  }, [playback?.progressMs, playback?.timestamp, track?.uri]);

  // Isolated 1s client ticker so track lists never re-render
  useEffect(() => {
    if (!isPlaying || durationMs <= 0) return;
    const id = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return;
      setDisplayMs((prev) => Math.min(durationMs, prev + 1000));
    }, 1000);
    return () => window.clearInterval(id);
  }, [isPlaying, durationMs]);

  const activeDevice =
    playback?.device ||
    devices.find((d) => d.isActive) ||
    devices.find((d) => d.id === selectedDeviceId) ||
    null;

  const remoteVolume = activeDevice?.volumePercent ?? null;
  const shownVolume = draftVolume ?? remoteVolume ?? 0;
  const supportsVolume = activeDevice ? activeDevice.supportsVolume && remoteVolume !== null : false;

  const shownMs = draggingMs ?? displayMs;
  const progressPct = durationMs > 0 ? Math.min(100, (shownMs / durationMs) * 100) : 0;

  const commitSeek = (nextMs: number) => {
    setDisplayMs(nextMs);
    setDraggingMs(null);
    onSeek(nextMs);
  };

  const handleVolumeCommit = (vol: number) => {
    const clamped = Math.max(0, Math.min(100, Math.round(vol)));
    if (clamped > 0) lastMutedVolRef.current = clamped;
    setDraftVolume(null);
    onVolume(clamped);
  };

  const handleMuteToggle = () => {
    if (!supportsVolume) return;
    if (shownVolume > 0) {
      lastMutedVolRef.current = shownVolume;
      handleVolumeCommit(0);
    } else {
      handleVolumeCommit(lastMutedVolRef.current || 50);
    }
  };

  const RepeatIcon = playback?.repeatState === 'track' ? Repeat1 : Repeat;

  return (
    <section
      aria-label="Now Playing"
      className="flex h-full flex-col justify-between gap-4 rounded-2xl border border-white/[0.08] bg-[#0a0a0d] p-4 sm:p-5"
    >
      {compactHeader}

      {/* Top row: active device badge + queue button */}
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onOpenDevices}
          className={`inline-flex min-w-0 items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors active:scale-[0.98] ${
            activeDevice?.isActive
              ? 'border-[#1DB954]/35 bg-[#1DB954]/10 text-[#1DB954]'
              : 'border-white/[0.1] bg-[#121217] text-zinc-300 hover:border-white/25'
          }`}
        >
          {activeDevice ? (
            <>
              <DeviceIcon device={activeDevice} className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">{activeDevice.name}</span>
              <span className="hidden shrink-0 font-mono text-[10px] opacity-75 sm:inline">
                · {getDeviceLabel(activeDevice)}
              </span>
            </>
          ) : (
            <>
              <Speaker className="h-3.5 w-3.5 shrink-0" />
              <span className="truncate">Select Device</span>
            </>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenQueue}
          title="Open Queue"
          aria-label="Open Queue"
          className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-[#121217] px-2.5 text-xs font-medium text-zinc-300 transition-colors hover:border-white/20 hover:text-white active:scale-95"
        >
          <ListMusic className="h-3.5 w-3.5" />
          <span>Queue</span>
        </button>
      </div>

      {/* Album art */}
      <div className="mx-auto w-full max-w-[290px]">
        <div className="relative aspect-square w-full overflow-hidden rounded-2xl border border-white/[0.08] bg-[#131318]">
          {coverUrl ? (
            <img
              src={coverUrl}
              alt={track?.album?.name || title}
              loading="eager"
              decoding="async"
              className="h-full w-full object-cover"
            />
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-zinc-600">
              <Music2 className="h-14 w-14" />
              <span className="font-mono text-[11px]">Spotify Connect</span>
            </div>
          )}
        </div>
      </div>

      {/* Track Title + Artist + Like */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-lg font-semibold tracking-tight text-zinc-50 sm:text-xl">
            {title}
          </h2>
          {track?.artists?.[0]?.id && onOpenArtist ? (
            <button
              type="button"
              onClick={() => onOpenArtist(track.artists[0].id)}
              className="mt-0.5 block max-w-full truncate text-left text-sm text-zinc-400 hover:text-zinc-200 hover:underline"
            >
              {subtitle}
            </button>
          ) : (
            <p className="mt-0.5 truncate text-sm text-zinc-400">{subtitle}</p>
          )}
          {track?.album?.name && (
            track.album.id && onOpenAlbum ? (
              <button
                type="button"
                onClick={() => onOpenAlbum(track.album.id)}
                className="mt-0.5 block max-w-full truncate text-left font-mono text-[11px] text-zinc-500 hover:text-zinc-300 hover:underline"
              >
                {track.album.name}
              </button>
            ) : (
              <p className="mt-0.5 truncate font-mono text-[11px] text-zinc-500">
                {track.album.name}
              </p>
            )
          )}
        </div>

        {track && (
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => onToggleLike(track, !isLiked)}
              aria-label={isLiked ? 'Unlike current track' : 'Like current track'}
              className={`flex h-11 w-11 items-center justify-center rounded-xl border transition-colors active:scale-95 ${
                isLiked
                  ? 'border-[#1DB954]/35 bg-[#1DB954]/10 text-[#1DB954]'
                  : 'border-white/[0.08] bg-[#121217] text-zinc-400 hover:text-zinc-100'
              }`}
            >
              <Heart className={`h-5 w-5 ${isLiked ? 'fill-[#1DB954]' : ''}`} />
            </button>
            {onAddToPlaylist && (
              <button
                type="button"
                onClick={() => onAddToPlaylist(track)}
                title="Add to playlist"
                aria-label="Add current track to playlist"
                className="flex h-11 w-11 items-center justify-center rounded-xl border border-white/[0.08] bg-[#121217] text-zinc-400 transition-colors hover:text-zinc-100 active:scale-95"
              >
                <ListPlus className="h-5 w-5" />
              </button>
            )}
          </div>
        )}
      </div>

      {/* Seek bar */}
      <div className="space-y-1.5">
        <div className="relative flex h-7 items-center">
          <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.12]">
            <div
              className="h-full rounded-full bg-[#1DB954]"
              style={{ width: `${progressPct}%` }}
            />
          </div>
          <input
            type="range"
            min={0}
            max={Math.max(1, durationMs)}
            step={1000}
            value={Math.min(shownMs, Math.max(1, durationMs))}
            disabled={durationMs <= 0}
            aria-label="Seek track position"
            onChange={(e) => setDraggingMs(Number(e.target.value))}
            onMouseUp={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
            onTouchEnd={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
            onKeyUp={(e) => commitSeek(Number((e.target as HTMLInputElement).value))}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          />
        </div>
        <div className="flex items-center justify-between font-mono text-[11px] tabular-nums text-zinc-500">
          <span>{formatDuration(shownMs)}</span>
          <span>{formatDuration(durationMs)}</span>
        </div>
      </div>

      {/* Big tactile transport buttons for 17-inch tablet */}
      <div className="flex items-center justify-between gap-2 px-1">
        <button
          type="button"
          onClick={onToggleShuffle}
          disabled={!playback}
          aria-label={playback?.shuffleState ? 'Disable shuffle' : 'Enable shuffle'}
          className={`flex h-12 w-12 items-center justify-center rounded-xl border transition-colors active:scale-95 disabled:opacity-35 ${
            playback?.shuffleState
              ? 'border-[#1DB954]/40 bg-[#1DB954]/12 text-[#1DB954]'
              : 'border-white/[0.06] bg-[#121217] text-zinc-400 hover:text-zinc-100'
          }`}
        >
          <Shuffle className="h-5 w-5" />
        </button>

        <button
          type="button"
          onClick={onPrevious}
          disabled={!playback && devices.length === 0}
          aria-label="Previous track"
          className="flex h-12 w-12 items-center justify-center rounded-xl border border-white/[0.08] bg-[#121217] text-zinc-100 transition-colors hover:border-white/25 hover:bg-white/[0.08] active:scale-95 disabled:opacity-35"
        >
          <SkipBack className="h-5 w-5 fill-current" />
        </button>

        <button
          type="button"
          onClick={onTogglePlay}
          disabled={busyAction === 'play' || busyAction === 'pause'}
          aria-label={isPlaying ? 'Pause' : 'Play'}
          className="flex h-16 w-16 items-center justify-center rounded-full bg-[#1DB954] text-black transition-transform hover:bg-[#22c95d] active:scale-95 disabled:opacity-60"
        >
          {busyAction === 'play' || busyAction === 'pause' ? (
            <Loader2 className="h-7 w-7 animate-spin" />
          ) : isPlaying ? (
            <Pause className="h-7 w-7 fill-current" />
          ) : (
            <Play className="ml-0.5 h-7 w-7 fill-current" />
          )}
        </button>

        <button
          type="button"
          onClick={onNext}
          disabled={!playback && devices.length === 0}
          aria-label="Next track"
          className="flex h-12 w-12 items-center justify-center rounded-xl border border-white/[0.08] bg-[#121217] text-zinc-100 transition-colors hover:border-white/25 hover:bg-white/[0.08] active:scale-95 disabled:opacity-35"
        >
          <SkipForward className="h-5 w-5 fill-current" />
        </button>

        <button
          type="button"
          onClick={onCycleRepeat}
          disabled={!playback}
          aria-label={`Repeat mode: ${playback?.repeatState || 'off'}`}
          className={`flex h-12 w-12 items-center justify-center rounded-xl border transition-colors active:scale-95 disabled:opacity-35 ${
            playback && playback.repeatState !== 'off'
              ? 'border-[#1DB954]/40 bg-[#1DB954]/12 text-[#1DB954]'
              : 'border-white/[0.06] bg-[#121217] text-zinc-400 hover:text-zinc-100'
          }`}
        >
          <RepeatIcon className="h-5 w-5" />
        </button>
      </div>

      {/* Volume controls */}
      <div className="space-y-2 rounded-xl border border-white/[0.07] bg-[#0f0f13] px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleMuteToggle}
              disabled={!supportsVolume}
              aria-label={shownVolume === 0 ? 'Unmute' : 'Mute'}
              className="flex h-9 w-9 items-center justify-center rounded-lg text-zinc-300 hover:bg-white/[0.06] disabled:opacity-40"
            >
              {shownVolume === 0 ? (
                <VolumeX className="h-4 w-4" />
              ) : shownVolume < 50 ? (
                <Volume1 className="h-4 w-4" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
            </button>
            <span className="font-mono text-xs tabular-nums text-zinc-300">
              {supportsVolume ? `${shownVolume}%` : 'Fixed'}
            </span>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              disabled={!supportsVolume}
              onClick={() => handleVolumeCommit(shownVolume - 5)}
              className="flex h-8 w-8 items-center justify-center rounded-md border border-white/[0.08] bg-[#17171d] font-mono text-xs text-zinc-200 hover:bg-white/[0.1] active:scale-95 disabled:opacity-35"
              aria-label="Decrease volume"
            >
              −
            </button>
            <button
              type="button"
              disabled={!supportsVolume}
              onClick={() => handleVolumeCommit(shownVolume + 5)}
              className="flex h-8 w-8 items-center justify-center rounded-md border border-white/[0.08] bg-[#17171d] font-mono text-xs text-zinc-200 hover:bg-white/[0.1] active:scale-95 disabled:opacity-35"
              aria-label="Increase volume"
            >
              +
            </button>
          </div>
        </div>

        <div className="relative flex h-6 items-center">
          <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.12]">
            <div
              className={`h-full rounded-full ${supportsVolume ? 'bg-zinc-100' : 'bg-zinc-700'}`}
              style={{ width: `${supportsVolume ? shownVolume : 0}%` }}
            />
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={1}
            value={supportsVolume ? shownVolume : 0}
            disabled={!supportsVolume}
            aria-label="Volume"
            onChange={(e) => setDraftVolume(Number(e.target.value))}
            onMouseUp={(e) => handleVolumeCommit(Number((e.target as HTMLInputElement).value))}
            onTouchEnd={(e) => handleVolumeCommit(Number((e.target as HTMLInputElement).value))}
            onKeyUp={(e) => handleVolumeCommit(Number((e.target as HTMLInputElement).value))}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0 disabled:cursor-not-allowed"
          />
        </div>
      </div>

      {/* Quick device switcher chips (Alexa / Laptop / Phone) */}
      <div className="space-y-2 border-t border-white/[0.06] pt-3">
        <div className="flex items-center justify-between">
          <span className="font-mono text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
            Play On
          </span>
          <button
            type="button"
            onClick={onRefreshDevices}
            disabled={loadingDevices}
            className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-zinc-400 hover:bg-white/[0.06] hover:text-zinc-200 disabled:opacity-40"
          >
            <RefreshCw className={`h-3 w-3 ${loadingDevices ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>

        {devices.length === 0 ? (
          <p className="text-[11px] leading-relaxed text-zinc-500">
            No devices online yet. Say <span className="text-zinc-300">&ldquo;Alexa, Spotify Connect&rdquo;</span> or open Spotify on your phone or laptop.
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {devices.slice(0, 6).map((dev) => {
              const active = dev.isActive || (!playback?.device && dev.id === selectedDeviceId);
              return (
                <button
                  key={dev.id}
                  type="button"
                  disabled={dev.isRestricted || busyAction === `device:${dev.id}`}
                  onClick={() => onTransferDevice(dev.id, isPlaying)}
                  className={`inline-flex max-w-full items-center gap-1.5 rounded-lg border px-2.5 py-2 text-xs font-medium transition-colors active:scale-95 disabled:opacity-40 ${
                    active
                      ? 'border-[#1DB954]/45 bg-[#1DB954]/12 text-[#1DB954]'
                      : 'border-white/[0.08] bg-[#121217] text-zinc-300 hover:border-white/25 hover:text-white'
                  }`}
                >
                  <DeviceIcon device={dev} className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate">{dev.name}</span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
});
