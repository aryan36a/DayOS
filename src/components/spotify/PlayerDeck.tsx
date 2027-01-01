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
  const coverUrl =
    track?.album?.imageLarge || track?.album?.imageSmall || playback?.episodeImage || '';
  const isPlaying = Boolean(playback?.isPlaying);
  const title = track?.name || playback?.episodeTitle || 'Nothing Playing';
  const subtitle = track
    ? formatArtists(track.artists)
    : playback?.episodeShow || 'Choose a track or playlist';

  const [displayMs, setDisplayMs] = useState(playback?.progressMs || 0);
  const [draggingMs, setDraggingMs] = useState<number | null>(null);
  const [draftVolume, setDraftVolume] = useState<number | null>(null);
  const lastMutedVolRef = useRef<number>(60);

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
      className="flex h-full min-h-0 flex-col overflow-hidden bg-[#08080b] px-4 py-3 sm:px-5 sm:py-4 [@media(max-height:500px)]:px-4 [@media(max-height:500px)]:py-2.5"
    >
      {compactHeader}

      {/* Top status strip */}
      <div className="flex shrink-0 items-center justify-between gap-2 pb-2 [@media(max-height:500px)]:pb-1.5">
        <button
          type="button"
          onClick={onOpenDevices}
          className={`inline-flex min-w-0 items-center gap-2 text-xs font-medium transition-colors ${
            activeDevice?.isActive ? 'text-[#1DB954]' : 'text-zinc-400 hover:text-zinc-100'
          }`}
        >
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              activeDevice?.isActive ? 'bg-[#1DB954]' : 'bg-zinc-600'
            }`}
          />
          <span className="truncate">
            {activeDevice ? activeDevice.name : 'No active device'}
          </span>
          {activeDevice && (
            <span className="hidden shrink-0 font-mono text-[10px] opacity-70 sm:inline">
              {getDeviceLabel(activeDevice)}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenQueue}
          className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-2.5 text-xs font-medium text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-zinc-100"
        >
          <ListMusic className="h-3.5 w-3.5" />
          Queue
        </button>
      </div>

      {/* Responsive body: stacked vertically normally, side-by-side on short phone landscape */}
      <div className="flex min-h-0 flex-1 flex-col [@media(max-height:500px)]:grid [@media(max-height:500px)]:grid-cols-[minmax(0,0.85fr)_minmax(0,1.35fr)] [@media(max-height:500px)]:items-center [@media(max-height:500px)]:gap-5">
        {/* Hero Artwork */}
        <div className="flex min-h-[110px] flex-1 items-center justify-center overflow-hidden py-1.5 [@media(max-height:500px)]:h-full [@media(max-height:500px)]:min-h-0 [@media(max-height:500px)]:py-0">
          {coverUrl ? (
            <img
              src={coverUrl}
              alt={track?.album?.name || title}
              loading="eager"
              decoding="async"
              className="aspect-square max-h-full max-w-full rounded-2xl bg-[#121218] object-cover"
            />
          ) : (
            <div className="flex aspect-square h-full max-h-[260px] max-w-full flex-col items-center justify-center gap-2 rounded-2xl bg-[#121218] text-zinc-600">
              <Music2 className="h-14 w-14 opacity-50" />
              <span className="font-mono text-[11px] uppercase tracking-widest opacity-60">
                Spotify
              </span>
            </div>
          )}
        </div>

        {/* Bottom Controls Cluster */}
        <div className="shrink-0 space-y-2.5 pt-2 xl:space-y-3.5 xl:pt-3 [@media(max-height:500px)]:space-y-1.5 [@media(max-height:500px)]:pt-0">
          {/* Track Info + Like / Add */}
          <div className="flex items-center justify-between gap-3">
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-xl font-bold tracking-tight text-white [@media(max-height:500px)]:text-base">
                {title}
              </h2>
              <div className="mt-0.5 flex items-center gap-1.5 truncate text-sm text-zinc-400 [@media(max-height:500px)]:text-xs">
                {track?.artists?.[0]?.id && onOpenArtist ? (
                  <button
                    type="button"
                    onClick={() => onOpenArtist(track.artists[0].id)}
                    className="truncate hover:text-zinc-100 hover:underline"
                  >
                    {subtitle}
                  </button>
                ) : (
                  <span className="truncate">{subtitle}</span>
                )}
                {track?.album?.name && (
                  <>
                    <span className="text-zinc-600">·</span>
                    {track.album.id && onOpenAlbum ? (
                      <button
                        type="button"
                        onClick={() => onOpenAlbum(track.album.id)}
                        className="truncate text-zinc-500 hover:text-zinc-200 hover:underline"
                      >
                        {track.album.name}
                      </button>
                    ) : (
                      <span className="truncate text-zinc-500">{track.album.name}</span>
                    )}
                  </>
                )}
              </div>
            </div>

            {track && (
              <div className="flex shrink-0 items-center gap-0.5">
                <button
                  type="button"
                  onClick={() => onToggleLike(track, !isLiked)}
                  aria-label={isLiked ? 'Unlike track' : 'Like track'}
                  className={`flex h-10 w-10 items-center justify-center rounded-full transition-colors active:scale-95 ${
                    isLiked
                      ? 'text-[#1DB954] hover:bg-[#1DB954]/10'
                      : 'text-zinc-400 hover:bg-white/[0.06] hover:text-white'
                  }`}
                >
                  <Heart className={`h-5 w-5 ${isLiked ? 'fill-[#1DB954]' : ''}`} />
                </button>
                {onAddToPlaylist && (
                  <button
                    type="button"
                    onClick={() => onAddToPlaylist(track)}
                    aria-label="Add track to playlist"
                    className="flex h-10 w-10 items-center justify-center rounded-full text-zinc-400 transition-colors hover:bg-white/[0.06] hover:text-white active:scale-95"
                  >
                    <ListPlus className="h-5 w-5" />
                  </button>
                )}
              </div>
            )}
          </div>

          {/* Seek Bar */}
          <div className="space-y-1 [@media(max-height:500px)]:space-y-0.5">
            <div className="relative flex h-6 items-center [@media(max-height:500px)]:h-4">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.14]">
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

          {/* Transport Controls */}
          <div className="flex items-center justify-between px-1">
            <button
              type="button"
              onClick={onToggleShuffle}
              disabled={!playback}
              aria-label={playback?.shuffleState ? 'Disable shuffle' : 'Enable shuffle'}
              className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors active:scale-95 disabled:opacity-30 [@media(max-height:500px)]:h-9 [@media(max-height:500px)]:w-9 ${
                playback?.shuffleState
                  ? 'text-[#1DB954] hover:bg-[#1DB954]/10'
                  : 'text-zinc-400 hover:bg-white/[0.06] hover:text-white'
              }`}
            >
              <Shuffle className="h-5 w-5 [@media(max-height:500px)]:h-4 [@media(max-height:500px)]:w-4" />
            </button>

            <button
              type="button"
              onClick={onPrevious}
              disabled={!playback && devices.length === 0}
              aria-label="Previous track"
              className="flex h-12 w-12 items-center justify-center rounded-full text-zinc-100 transition-colors hover:bg-white/[0.07] active:scale-95 disabled:opacity-30 [@media(max-height:500px)]:h-10 [@media(max-height:500px)]:w-10"
            >
              <SkipBack className="h-6 w-6 fill-current [@media(max-height:500px)]:h-5 [@media(max-height:500px)]:w-5" />
            </button>

            <button
              type="button"
              onClick={onTogglePlay}
              disabled={busyAction === 'play' || busyAction === 'pause'}
              aria-label={isPlaying ? 'Pause' : 'Play'}
              className="flex h-14 w-14 items-center justify-center rounded-full bg-white text-black transition-transform hover:scale-[1.03] active:scale-95 disabled:opacity-60 xl:h-16 xl:w-16 [@media(max-height:500px)]:h-12 [@media(max-height:500px)]:w-12"
            >
              {busyAction === 'play' || busyAction === 'pause' ? (
                <Loader2 className="h-7 w-7 animate-spin [@media(max-height:500px)]:h-5 [@media(max-height:500px)]:w-5" />
              ) : isPlaying ? (
                <Pause className="h-7 w-7 fill-current [@media(max-height:500px)]:h-5 [@media(max-height:500px)]:w-5" />
              ) : (
                <Play className="ml-0.5 h-7 w-7 fill-current [@media(max-height:500px)]:h-5 [@media(max-height:500px)]:w-5" />
              )}
            </button>

            <button
              type="button"
              onClick={onNext}
              disabled={!playback && devices.length === 0}
              aria-label="Next track"
              className="flex h-12 w-12 items-center justify-center rounded-full text-zinc-100 transition-colors hover:bg-white/[0.07] active:scale-95 disabled:opacity-30 [@media(max-height:500px)]:h-10 [@media(max-height:500px)]:w-10"
            >
              <SkipForward className="h-6 w-6 fill-current [@media(max-height:500px)]:h-5 [@media(max-height:500px)]:w-5" />
            </button>

            <button
              type="button"
              onClick={onCycleRepeat}
              disabled={!playback}
              aria-label={`Repeat mode: ${playback?.repeatState || 'off'}`}
              className={`flex h-11 w-11 items-center justify-center rounded-full transition-colors active:scale-95 disabled:opacity-30 [@media(max-height:500px)]:h-9 [@media(max-height:500px)]:w-9 ${
                playback && playback.repeatState !== 'off'
                  ? 'text-[#1DB954] hover:bg-[#1DB954]/10'
                  : 'text-zinc-400 hover:bg-white/[0.06] hover:text-white'
              }`}
            >
              <RepeatIcon className="h-5 w-5 [@media(max-height:500px)]:h-4 [@media(max-height:500px)]:w-4" />
            </button>
          </div>

          {/* Minimal Volume Row */}
          <div className="flex items-center gap-2 pt-0.5">
            <button
              type="button"
              onClick={handleMuteToggle}
              disabled={!supportsVolume}
              aria-label={shownVolume === 0 ? 'Unmute' : 'Mute'}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-zinc-400 hover:bg-white/[0.06] hover:text-white disabled:opacity-35"
            >
              {shownVolume === 0 ? (
                <VolumeX className="h-4 w-4" />
              ) : shownVolume < 50 ? (
                <Volume1 className="h-4 w-4" />
              ) : (
                <Volume2 className="h-4 w-4" />
              )}
            </button>

            <button
              type="button"
              disabled={!supportsVolume}
              onClick={() => handleVolumeCommit(shownVolume - 5)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs text-zinc-400 hover:bg-white/[0.07] hover:text-white disabled:opacity-30"
              aria-label="Volume down"
            >
              −
            </button>

            <div className="relative flex h-5 flex-1 items-center">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.14]">
                <div
                  className={`h-full rounded-full ${supportsVolume ? 'bg-zinc-200' : 'bg-zinc-700'}`}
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

            <button
              type="button"
              disabled={!supportsVolume}
              onClick={() => handleVolumeCommit(shownVolume + 5)}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs text-zinc-400 hover:bg-white/[0.07] hover:text-white disabled:opacity-30"
              aria-label="Volume up"
            >
              +
            </button>

            <span className="w-9 shrink-0 text-right font-mono text-[11px] tabular-nums text-zinc-500">
              {supportsVolume ? `${shownVolume}%` : '—'}
            </span>
          </div>

          {/* Clean 1-Tap Device Bar (wraps cleanly so no device name is ever clipped!) */}
          <div className="flex items-start gap-1.5 border-t border-white/[0.07] pt-2.5 [@media(max-height:500px)]:pt-1.5">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {devices.length === 0 ? (
                <button
                  type="button"
                  onClick={onOpenDevices}
                  className="text-xs text-zinc-500 hover:text-zinc-200"
                >
                  No devices found · tap to connect Alexa / laptop / phone
                </button>
              ) : (
                devices.slice(0, 6).map((dev) => {
                  const active = dev.isActive || (!playback?.device && dev.id === selectedDeviceId);
                  return (
                    <button
                      key={dev.id}
                      type="button"
                      disabled={dev.isRestricted || busyAction === `device:${dev.id}`}
                      onClick={() => onTransferDevice(dev.id, isPlaying)}
                      className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors active:scale-95 disabled:opacity-40 ${
                        active
                          ? 'bg-[#1DB954]/15 text-[#1DB954]'
                          : 'bg-white/[0.05] text-zinc-400 hover:bg-white/[0.1] hover:text-zinc-100'
                      }`}
                    >
                      <DeviceIcon device={dev} className="h-3 w-3 shrink-0" />
                      <span className="max-w-[130px] truncate">{dev.name}</span>
                    </button>
                  );
                })
              )}
            </div>
            <button
              type="button"
              onClick={onRefreshDevices}
              disabled={loadingDevices}
              title="Refresh devices"
              aria-label="Refresh devices"
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-zinc-500 hover:bg-white/[0.06] hover:text-zinc-200 disabled:opacity-40"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loadingDevices ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
});
